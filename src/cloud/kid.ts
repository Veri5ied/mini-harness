import { DurableObject } from "cloudflare:workers";
import { isTimeZone } from "../core/time";
import { systemClock } from "../core/util";
import { packsFor } from "../domains";
import { OpenExchangeRates, OpenMeteoWeather, OsmMaps } from "../domains/freeServices";
import { OpenRouterWeb } from "../domains/openrouterWeb";
import { Harness } from "../harness";
import { modelFromEnv } from "../model/choose";
import type { ModelPort } from "../model/model";
import { Db } from "../store/db";
import { snapshot } from "../ui/snapshot";
import { SUGGESTIONS } from "../ui/suggestions";
import { DurableSqlite } from "./durableSqlite";
import { FetchPageReader } from "./fetchPage";

export interface Env {
  KID: DurableObjectNamespace<Kid>;
  INVITE_SECRET: string;
  OPENROUTER_API_KEY: string;
  /** Comma list of provider:model, tried in order (decision 0017). */
  MODELS?: string;
  MODEL?: string;
  /** "on" to give Kid OpenRouter web search, which costs per search. */
  WEB_SEARCH?: string;
  DEFAULT_TIME_ZONE?: string;
  /** Comma list of person ids whose invite no longer works. */
  REVOKED?: string;
}

const MAX_TICKS_PER_WAKE = 20;

/**
 * One person's Kid (decision 0025). The object holds that person's harness: its SQLite is their
 * memory, tasks, reminders and lists, and its alarm is the harness's clock, set to the next time
 * there is work. Nothing runs between wakes, and nothing is shared with anyone else's object.
 */
export class Kid extends DurableObject<Env> {
  private harness: Harness;
  private person = "";
  private timeZone: string;
  private web: boolean;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.timeZone = env.DEFAULT_TIME_ZONE ?? "Africa/Lagos";
    this.web = env.WEB_SEARCH === "on";
    // With no key the object still starts: each model call fails plainly, and the harness says so.
    const model: ModelPort = env.OPENROUTER_API_KEY
      ? modelFromEnv({ PROVIDER: "openrouter", MODELS: env.MODELS, MODEL: env.MODEL, OPENROUTER_API_KEY: env.OPENROUTER_API_KEY })
      : {
          name: "no model key yet",
          async complete() {
            throw new Error("OPENROUTER_API_KEY isn't set on this Worker");
          },
        };
    const services = {
      page: new FetchPageReader(),
      weather: new OpenMeteoWeather(),
      currency: new OpenExchangeRates(),
      maps: new OsmMaps(),
      ...(this.web && env.OPENROUTER_API_KEY ? { web: new OpenRouterWeb({ apiKey: env.OPENROUTER_API_KEY, model: env.MODEL ?? "google/gemini-3.1-flash-lite" }) } : {}),
    };
    this.harness = new Harness({
      db: new Db(new DurableSqlite(ctx.storage)),
      model,
      packs: packsFor(services),
      services,
      clock: systemClock,
      timeZoneOf: () => this.timeZone,
    });
    ctx.blockConcurrencyWhile(async () => {
      this.timeZone = (await ctx.storage.get<string>("time_zone")) ?? this.timeZone;
      this.person = (await ctx.storage.get<string>("person")) ?? "";
    });
  }

  override async fetch(request: Request): Promise<Response> {
    const person = request.headers.get("x-kid-person") ?? "";
    if (!person) return Response.json({ error: "no person" }, { status: 400 });
    if (this.person !== person) {
      this.person = person;
      await this.ctx.storage.put("person", person);
    }
    const url = new URL(request.url);
    const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};

    if (url.pathname === "/v1/play" && request.method === "GET") {
      const services = [...(this.web ? ["web search"] : []), "pages", "maps", "weather", "currency", "reminders", "lists", "calculator"];
      return Response.json({
        model: this.harness.modelName(),
        provider: "openrouter",
        keyFrom: "server",
        hosted: true,
        services,
        envOpenRouterKey: true,
        owner: person,
        suggestions: Object.entries(SUGGESTIONS)
          .filter(([name]) => this.web || !["search", "read", "book"].includes(name))
          .map(([name, s]) => ({ name, label: s.label, text: s.text, shows: s.shows })),
      });
    }
    if (url.pathname === "/v1/play/say" && request.method === "POST") {
      const tz = String(body.timeZone ?? "");
      if (tz && isTimeZone(tz) && tz !== this.timeZone) {
        this.timeZone = tz;
        await this.ctx.storage.put("time_zone", tz);
      }
      const suggestion = typeof body.suggestion === "string" ? SUGGESTIONS[body.suggestion] : undefined;
      const text = String(suggestion?.text ?? body.text ?? "").trim().slice(0, 2000);
      if (!text) return Response.json({ error: "say something" }, { status: 400 });
      this.harness.receiveMessage({ ownerId: person, messageId: crypto.randomUUID(), text });
      await this.wakeAt(Date.now());
      return Response.json({ sent: text });
    }
    const approval = /^\/v1\/play\/approvals\/([\w-]+)$/.exec(url.pathname);
    if (approval && request.method === "POST") {
      const decision = body.decision === "approved" ? "approved" : "declined";
      const out = this.harness.decideApproval({ ownerId: person, approvalId: approval[1]!, decision });
      await this.wakeAt(Date.now());
      return Response.json(out);
    }
    if (url.pathname === "/v1/ui/state" && request.method === "GET") return Response.json(snapshot(this.harness, person));
    return Response.json({ error: "not found" }, { status: 404 });
  }

  /** The harness's clock: run what is due, then sleep until the next thing is. */
  override async alarm(): Promise<void> {
    for (let i = 0; i < MAX_TICKS_PER_WAKE; i++) if ((await this.harness.tick()).turns === 0) break;
    const next = this.harness.nextWake();
    if (next) await this.wakeAt(Math.max(next.getTime(), Date.now() + 1000));
  }

  private async wakeAt(at: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || at < current) await this.ctx.storage.setAlarm(at);
  }
}
