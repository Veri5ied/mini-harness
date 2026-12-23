import { z } from "zod";
import type { DomainPack, Tool } from "../tools/tool";

const SENSITIVE = [/\b(?:\d[ -]?){13,19}\b/, /\b(password|passcode|pin|otp|cvv|one[- ]time code|bvn)\b/i];

const rememberInput = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/).describe("snake_case, e.g. favourite_cuisine"),
  value: z.string().min(1).max(200),
});

const remember: Tool<z.infer<typeof rememberInput>> = {
  name: "memory_remember",
  description:
    "Remember a lasting preference or fact about the person, such as a favourite cuisine or a dietary need. Replaces any earlier value for the same key. Never store payment details, passwords or codes.",
  input: rememberInput,
  kind: "write",
  approval: "never",
  external: false,
  guard: (input) =>
    SENSITIVE.some((pattern) => pattern.test(`${input.key} ${input.value}`))
      ? "That looks like a payment detail, a password or a code. Kid never stores those."
      : undefined,
  async run(input, ctx) {
    ctx.memory.remember(ctx.task.ownerId, input.key, input.value, ctx.task.id);
    return { content: `Remembered ${input.key}.`, result: { key: input.key } };
  },
  /** Memory lives in our own database, so a write either committed or it did not. */
  async check() {
    return undefined;
  },
};

export const memoryPack: DomainPack = { name: "memory", tools: [remember] };
