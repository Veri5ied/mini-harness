/**
 * Prints an invite link for one person (decision 0025).
 *
 *   npm run invite -- ada https://kid.<you>.workers.dev
 *
 * It asks for INVITE_SECRET, the same value set with `wrangler secret put INVITE_SECRET`, and
 * never prints or saves it. The link is the person's key to their own Kid: send it to them only.
 */
import { createInterface } from "node:readline/promises";
import { inviteToken } from "../src/cloud/invite";

const [person, base] = process.argv.slice(2);
if (!person || !base) {
  console.error("usage: npm run invite -- <person-id> <https://your-worker-url>");
  process.exit(1);
}
let secret = process.env.INVITE_SECRET ?? "";
if (!secret) {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  const write = (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput;
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => {
    if (s.includes("INVITE_SECRET")) write.call(rl, s);
  };
  secret = (await rl.question("INVITE_SECRET: ")).trim();
  rl.close();
  process.stderr.write("\n");
}
console.log(`${base.replace(/\/$/, "")}/join/${await inviteToken(secret, person)}`);
