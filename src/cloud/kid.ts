import { DurableObject } from "cloudflare:workers";
import { type Here, hereFrom } from "../core/place";
import { isTimeZone } from "../core/time";
import { systemClock } from "../core/util";
import { packsFor } from "../domains";
import { OpenExchangeRates, OpenMeteoWeather, OsmMaps } from "../domains/freeServices";
import { OpenRouterWeb } from "../domains/openrouterWeb";
import { Harness } from "../harness";
import { checkOpenRouterKey, OpenRouterModel } from "../model/openrouter";
import { ModelSlot } from "../model/slot";
import type { WebResults, WebService } from "../domains/web";
import { DefiniteFailure, type Services } from "../tools/tool";
import { open, seal } from "./vault";
import { Db } from "../store/db";
import { snapshot } from "../ui/snapshot";
import { SUGGESTIONS } from "../ui/suggestions";
import { DurableSqlite } from "./durableSqlite";
import { FetchPageReader } from "./fetchPage";

export interface Env {
  KID: DurableObjectNamespace<Kid>;
  GATE: DurableObjectNamespace;
  /** "on" lets anyone start their own Kid from the front page (decision 0027). */
  OPEN_SIGNUP?: string;
  /** New people a day, in all and from one network. */
  SIGNUPS_PER_DAY?: string;
  SIGNUPS_PER_NETWORK?: string;
  /** Requests one person may make a day, so nobody uses up the shared free quota. */
  REQUESTS_PER_PERSON?: string;
  INVITE_SECRET: string;
  /** Seals each person's own OpenRouter key before it is stored (decision 0026). */
  KEY_SECRET: string;
  DEFAULT_TIME_ZONE?: string;
  /** Comma list of person ids whose invite no longer works. */
  REVOKED?: string;
}

const MAX_TICKS_PER_WAKE = 20;

/** Until the person adds their key, search says so plainly rather than pretend. */
const notConnected: WebService = {
  async search(): Promise<WebResults> {
    throw new DefiniteFailure("web search needs your OpenRouter key: add it in the model picker");
  },
};

/**
 * One person's Kid (decision 0025). The object holds that person's harness: its SQLite is their
 * memory, tasks, reminders and lists, and its alarm is the harness's clock, set to the next time
 * there is work. Nothing runs between wakes, and nothing is shared with anyone else's object.
 */
export class Kid extends DurableObject<Env> {
  private harness: Harness;
  private readonly model = new ModelSlot();
  private services: { web: WebService; maps: OsmMaps } & Services;
  private person = "";
  private timeZone: string;
  private here: Here | undefined;
  private apiKey = "";
  /** Today's requests: counted in memory and saved every 50, so counting costs few writes. */
  private used = { day: "", n: 0 };
  private modelId = "";

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.timeZone = env.DEFAULT_TIME_ZONE ?? "Africa/Lagos";
    this.services = {
      web: notConnected,
      page: new FetchPageReader(),
      weather: new OpenMeteoWeather(),
      currency: new OpenExchangeRates(),
      maps: new OsmMaps(),
    };
    this.harness = new Harness({
      db: new Db(new DurableSqlite(ctx.storage)),
      model: this.model,
      packs: packsFor(this.services),
      services: this.services,
      clock: systemClock,
      timeZoneOf: () => this.timeZone,
      hereOf: () => this.here,
    });
    ctx.blockConcurrencyWhile(async () => {
      this.timeZone = (await ctx.storage.get<string>("time_zone")) ?? this.timeZone;
      this.here = await ctx.storage.get<Here>("here");
      this.person = (await ctx.storage.get<string>("person")) ?? "";
      const sealed = await ctx.storage.get<string>("openrouter_key");
      const modelId = await ctx.storage.get<string>("model");
      const key = sealed && this.person ? await open(env.KEY_SECRET, this.person, sealed) : undefined;
      if (key && modelId) this.use(key, modelId);
    });
  }

  /** The person's own key and model: every model call and web search is on their account. */
  private use(apiKey: string, modelId: string): void {
    this.apiKey = apiKey;
    this.modelId = modelId;
    this.model.set(new OpenRouterModel({ model: modelId, apiKey }));
    this.services.web = new OpenRouterWeb({ apiKey, model: modelId });
  }

  override async fetch(request: Request): Promise<Response> {
    const person = request.headers.get("x-kid-person") ?? "";
    if (!person) return Response.json({ error: "no person" }, { status: 400 });
    if (this.person !== person) {
      this.person = person;
      await this.ctx.storage.put("person", person);
    }
    const day = new Date().toISOString().slice(0, 10);
    if (this.used.day !== day) {
      const saved = await this.ctx.storage.get<{ day: string; n: number }>("used");
      this.used = saved?.day === day ? saved : { day, n: 0 };
    }
    this.used.n++;
    if (this.used.n % 50 === 0) await this.ctx.storage.put("used", this.used);
    const limit = Number(this.env.REQUESTS_PER_PERSON ?? 8000);
    if (this.used.n > limit) return Response.json({ error: "You've reached today's limit on this free Kid. It resets at midnight UTC." }, { status: 429 });
    const url = new URL(request.url);
    const body = request.method === "POST" ? ((await request.json().catch(() => ({}))) as Record<string, unknown>) : {};

    if (url.pathname === "/v1/play" && request.method === "GET") {
      const services = [...(this.apiKey ? ["web search"] : []), "pages", "maps", "weather", "currency", "reminders", "lists", "calculator"];
      return Response.json({
        model: this.model.ready ? this.modelId : null,
        provider: "openrouter",
        keyFrom: "browser",
        hosted: true,
        services,
        // The page may pick another model without pasting the key again.
        envOpenRouterKey: Boolean(this.apiKey),
        owner: person,
        near: this.here?.label ?? null,
        suggestions: Object.entries(SUGGESTIONS)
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
    if (url.pathname === "/v1/play/model" && request.method === "POST") {
      const id = String(body.model ?? "").trim();
      const pasted = String(body.apiKey ?? "").trim();
      const key = pasted || this.apiKey;
      if (!id || id.length > 200) return Response.json({ error: "pick a model" }, { status: 400 });
      if (!key) return Response.json({ error: "paste your OpenRouter key first" }, { status: 400 });
      if (pasted) {
        const check = await checkOpenRouterKey(pasted).catch((error: Error) => ({ ok: false as const, reason: `can't reach OpenRouter: ${error.message}` }));
        if (!check.ok) return Response.json({ error: check.reason }, { status: 400 });
        await this.ctx.storage.put("openrouter_key", await seal(this.env.KEY_SECRET, person, pasted));
      }
      await this.ctx.storage.put("model", id);
      this.use(key, id);
      return Response.json({ model: id });
    }
    if (url.pathname === "/v1/play/location" && request.method === "POST") {
      const here = hereFrom(body.lat, body.lon, new Date());
      if (!here) return Response.json({ error: "not a place" }, { status: 400 });
      // Named again only when they have moved, so a page reload costs no map lookup.
      const same = this.here && this.here.lat === here.lat && this.here.lon === here.lon;
      const label = same ? this.here!.label : await this.services.maps.label(here.lat, here.lon).catch(() => "");
      this.here = { ...here, label };
      await this.ctx.storage.put("here", this.here);
      return Response.json({ near: label });
    }
    if (url.pathname === "/v1/play/forget-key" && request.method === "POST") {
      await this.ctx.storage.delete(["openrouter_key", "model"]);
      this.apiKey = "";
      this.modelId = "";
      this.model.clear();
      this.services.web = notConnected;
      return Response.json({ forgotten: true });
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
