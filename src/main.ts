import { openDb } from "./store/nodeSqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { systemClock } from "./core/util";
import { packsFor } from "./domains";
import { OpenExchangeRates, OpenMeteoWeather, OsmMaps } from "./domains/freeServices";
import { HttpPageReader } from "./domains/httpPage";
import { OpenRouterWeb } from "./domains/openrouterWeb";
import { Harness, type Sender } from "./harness";
import { modelFromEnv } from "./model/choose";
import { buildServer } from "./server";

const env = process.env;
const dbPath = env.DB_PATH ?? "data/kid.db";
const port = Number(env.PORT ?? 3000);
const tickMs = Number(env.TICK_MS ?? 1000);

/** API_TOKENS="token1:ownerA,token2:ownerB". Each token acts for exactly one owner. */
const owners = Object.fromEntries(
  (env.API_TOKENS ?? "")
    .split(",")
    .map((pair) => pair.trim().split(":"))
    .filter((pair): pair is [string, string] => pair.length === 2 && pair[0]!.length >= 16 && pair[1]!.length > 0),
);
if (Object.keys(owners).length === 0) throw new Error('Set API_TOKENS="<token of 16+ chars>:<ownerId>,..."');
mkdirSync(dirname(dbPath), { recursive: true });

/** Development delivery: print each message. Production swaps in a WhatsApp or push sender. */
const consoleSender: Sender = {
  async send(message) {
    console.log(`\n[to ${message.ownerId}] ${message.text}\n`);
  },
};

/**
 * Real services only (decision 0021). Each one is here when its credentials are set, and Kid gets
 * its tools only then. Web search runs on OpenRouter; WEB_MODEL picks the model that reads the pages.
 */
const services = {
  page: new HttpPageReader(),
  weather: new OpenMeteoWeather(),
  currency: new OpenExchangeRates(),
  maps: new OsmMaps(),
  ...(env.OPENROUTER_API_KEY ? { web: new OpenRouterWeb({ apiKey: env.OPENROUTER_API_KEY, model: env.WEB_MODEL ?? "openai/gpt-4.1-mini" }) } : {}),
};
const packs = packsFor(services);
console.log(`Kid's services: ${packs.map((p) => p.name).join(", ") || "none yet (set OPENROUTER_API_KEY for web search)"}`);

const harness = new Harness({
  db: openDb(dbPath),
  model: modelFromEnv(env),
  packs,
  services,
  clock: systemClock,
  sender: consoleSender,
  log: (event) => console.log(JSON.stringify(event)),
});

const app = buildServer(harness, { owners, operatorToken: env.OPERATOR_TOKEN, webhookSecret: env.WEBHOOK_SECRET, logger: true, ui: "operator" });

const timer = setInterval(() => {
  harness.tick().catch((error) => app.log.error(error, "tick failed"));
}, tickMs);

const shutdown = async () => {
  clearInterval(timer);
  await app.close();
  harness.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ port, host: "127.0.0.1" });
