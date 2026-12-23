import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { systemClock } from "./core/util";
import { DEFAULT_PACKS, fakeServices } from "./domains";
import { Harness, type Sender } from "./harness";
import { ClaudeModel, DEFAULT_MODEL } from "./model/model";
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

const harness = new Harness({
  dbPath,
  model: new ClaudeModel({ model: env.MODEL ?? DEFAULT_MODEL }),
  packs: DEFAULT_PACKS,
  // Fake services so the harness runs end to end on a laptop; real adapters implement the same interfaces.
  services: fakeServices(),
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
