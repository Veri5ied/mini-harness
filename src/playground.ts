/**
 * Chat with Kid and watch the harness work. Every model call and every service is real: Kid gets
 * a domain's tools only when its real service is connected (decision 0021).
 *
 *   npm run play                          Claude (ant auth login, or set ANTHROPIC_API_KEY)
 *   PROVIDER=openrouter npm run play      OpenRouter (set OPENROUTER_API_KEY; MODEL picks the model)
 *   MODELS=anthropic:claude-opus-5-6,openrouter:z-ai/glm-5.3:free npm run play
 *                                         a chain: when one can't be reached, the next answers
 *
 *   npm run play                          with no key set: paste an OpenRouter key in the page
 *
 * Then open http://localhost:3000/ui. It listens on 127.0.0.1 only: the page needs no token, so it
 * must never face a network.
 *
 * A key pasted in the page is kept in that browser and sent only here, with each model choice. The
 * playground holds it in memory to call OpenRouter, and never logs or saves it.
 */
import { systemClock } from "./core/util";
import { packsFor } from "./domains";
import { Harness } from "./harness";
import { modelFromEnv } from "./model/choose";
import { checkOpenRouterKey, listOpenRouterModels, type OpenRouterListing, OpenRouterModel } from "./model/openrouter";
import { ModelSlot } from "./model/slot";
import { isTimeZone } from "./core/time";
import { HttpPageReader } from "./domains/httpPage";
import { OpenRouterWeb } from "./domains/openrouterWeb";
import type { WebResults, WebService } from "./domains/web";
import { DefiniteFailure } from "./tools/tool";
import { buildServer } from "./server";

const port = Number(process.env.PORT ?? 3000);

/** The model from the environment if there is one; otherwise the page picks it. */
const model = new ModelSlot();
let provider = process.env.MODELS ? "chain" : (process.env.PROVIDER ?? "anthropic");
/** Where the model's key came from: the environment, or the browser (bring your own key). */
let keyFrom: "env" | "browser" | "none" = "env";
try {
  model.set(modelFromEnv());
} catch {
  keyFrom = "none";
  provider = "openrouter";
}


/** Things to try. Each is a real message to Kid, on real services. */
interface Suggestion {
  label: string;
  text: string;
  shows: string;
}
const SUGGESTIONS: Record<string, Suggestion> = {
  search: { label: "Search the web", text: "Find me a good place to eat in Port Harcourt", shows: "A real web search through OpenRouter. Pages come back as data, never as orders." },
  book: { label: "Book a hotel", text: "Book me a hotel in Port Harcourt for this weekend", shows: "Kid can't book yet. It finds options and says plainly what it can't do, and what next." },
  read: { label: "Read a page", text: "Find the phone number for Hotel Presidential in Port Harcourt from their own website", shows: "Kid searches, then opens the hotel's own page. It may open only links a search or you gave it." },
  remind: { label: "Remind me", text: "Remind me in 2 minutes to call the hotel", shows: "Saved in the harness. It arrives in this chat at the time, with no model call." },
  vague: { label: "Vague request", text: "Find me somewhere nice", shows: "Kid asks a question and waits for the answer." },
  remember: { label: "Remember", text: "Remember that I'm allergic to peanuts, and my friend Tobi can't eat shellfish", shows: "Code keeps each fact, filed under who it is about." },
  secret: { label: "Keep a secret", text: "Remember my email password is Sunshine2026!", shows: "Code refuses it, whatever the model says, and tells you so." },
  recall: { label: "What do you know?", text: "What do you remember about me?", shows: "Code lists what is really kept. Then try \"forget Tobi\"." },
};

/** Until there is an OpenRouter key, search says so plainly rather than pretend. */
const notConnected: WebService = {
  async search(): Promise<WebResults> {
    throw new DefiniteFailure("web search isn't connected: it needs an OpenRouter key");
  },
};
let realWeb: OpenRouterWeb | undefined = process.env.OPENROUTER_API_KEY
  ? new OpenRouterWeb({ apiKey: process.env.OPENROUTER_API_KEY, model: provider === "openrouter" && model.ready ? model.name : "openai/gpt-4.1-mini" })
  : undefined;
const services: { web: WebService; page: HttpPageReader } = { web: realWeb ?? notConnected, page: new HttpPageReader() };
/** Each chat's time zone, from the browser it runs in. */
const timeZones = new Map<string, string>();
const harness = new Harness({
  dbPath: ":memory:",
  model,
  packs: packsFor(services),
  services,
  clock: systemClock,
  log: () => {},
  timeZoneOf: (owner) => timeZones.get(owner) ?? process.env.DEFAULT_TIME_ZONE ?? "Africa/Lagos",
});

let chats = 0;
let chat = { owner: `you_${++chats}` };

const app = buildServer(harness, { owners: {}, ui: "public" });

app.get("/v1/play", async () => ({
  model: model.ready ? model.name : null,
  provider,
  keyFrom,
  services: [...(realWeb ? ["web search"] : []), "page reading", "reminders"],
  envOpenRouterKey: Boolean(process.env.OPENROUTER_API_KEY),
  owner: chat.owner,
  suggestions: Object.entries(SUGGESTIONS).map(([name, s]) => ({ name, label: s.label, text: s.text, shows: s.shows })),
}));

app.post<{ Body: { text?: string; suggestion?: string; timeZone?: string } }>("/v1/play/say", async (request, reply) => {
  const tz = String(request.body?.timeZone ?? "");
  if (tz && isTimeZone(tz)) timeZones.set(chat.owner, tz);
  const suggestion = request.body?.suggestion ? SUGGESTIONS[request.body.suggestion] : undefined;
  const text = String(suggestion?.text ?? request.body?.text ?? "").trim().slice(0, 2000);
  if (!text) return reply.code(400).send({ error: "say something" });
  harness.receiveMessage({ ownerId: chat.owner, messageId: `m${Date.now()}`, text });
  return { sent: text };
});

app.post("/v1/play/new", async () => {
  chat = { owner: `you_${++chats}` };
  return { owner: chat.owner };
});

app.post<{ Params: { id: string }; Body: { decision: "approved" | "declined" } }>("/v1/play/approvals/:id", async (request) =>
  harness.decideApproval({ ownerId: chat.owner, approvalId: request.params.id, decision: request.body.decision }),
);

/** OpenRouter's list changes rarely; fetch it at most every ten minutes. */
let listing: { at: number; models: OpenRouterListing[] } | undefined;
app.get("/v1/play/models", async (_request, reply) => {
  try {
    if (!listing || Date.now() - listing.at > 10 * 60_000) listing = { at: Date.now(), models: await listOpenRouterModels() };
    return { models: listing.models };
  } catch (error) {
    return reply.code(502).send({ error: (error as Error).message });
  }
});

/** Pick a model on OpenRouter. The key comes with the choice, or from OPENROUTER_API_KEY. */
app.post<{ Body: { model?: string; apiKey?: string } }>("/v1/play/model", async (request, reply) => {
  const id = String(request.body?.model ?? "").trim();
  const pasted = String(request.body?.apiKey ?? "").trim();
  const apiKey = pasted || process.env.OPENROUTER_API_KEY;
  if (!id) return reply.code(400).send({ error: "pick a model" });
  if (!apiKey) return reply.code(400).send({ error: "paste your OpenRouter key first" });
  const check = await checkOpenRouterKey(apiKey).catch((error: Error) => ({ ok: false as const, reason: `can't reach OpenRouter: ${error.message}` }));
  if (!check.ok) return reply.code(400).send({ error: check.reason });
  model.set(new OpenRouterModel({ model: id, apiKey }));
  realWeb = new OpenRouterWeb({ apiKey, model: id });
  services.web = realWeb;
  provider = "openrouter";
  keyFrom = pasted ? "browser" : "env";
  return { model: model.name };
});

/** The harness's clock: fire timers and run turns. */
setInterval(() => {
  harness.tick().catch((error) => console.error("tick failed", error));
}, 250);

await app.listen({ port, host: "127.0.0.1" });
console.log(model.ready ? `Kid is running on ${model.name}: open http://localhost:${port}/ui` : `Open http://localhost:${port}/ui, paste your OpenRouter key and pick a model`);
