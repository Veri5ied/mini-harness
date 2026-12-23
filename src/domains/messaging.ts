import { z } from "zod";
import { EXTERNAL_REPLY_GIVE_UP_MS } from "../core/limits";
import type { Target } from "../core/types";
import { type DomainPack, type Tool, serviceOf, targetIn, targetsOf, unknownTarget } from "../tools/tool";

export interface Contact {
  id: string;
  name: string;
  whatsapp: string;
}

export interface MessagingService {
  findContacts(ownerId: string, name: string): Promise<Contact[]>;
  send(input: { to: string; text: string; idempotencyKey: string }): Promise<{ messageId: string; threadId: string }>;
  findSent(idempotencyKey: string): Promise<{ messageId: string; threadId: string } | undefined>;
}

const messaging = (ctx: Parameters<Tool["run"]>[1]) => serviceOf<MessagingService>(ctx, "messaging");
const asTarget = (c: Contact): Target => ({ id: c.id, label: c.name, kind: "person", reach: { whatsapp: c.whatsapp } });

const contactsInput = z.strictObject({ name: z.string().min(1) });

const findContacts: Tool<z.infer<typeof contactsInput>> = {
  name: "messaging_find_contacts",
  description: "Find people in the person's contacts by name. Only people returned here, or targets another tool returned, can be messaged.",
  input: contactsInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(input, ctx) {
    const found = await messaging(ctx).findContacts(ctx.task.ownerId, input.name);
    return {
      content: found.length ? found.map((c) => `${c.id}: ${c.name}`).join("\n") : "No contacts matched.",
      targets: found.map(asTarget),
    };
  },
};

const sendInput = z.strictObject({
  target_id: z.string().describe("A person or venue id a search returned"),
  text: z.string().min(1).max(1000).describe("The exact message they will read"),
});

const sendWhatsApp: Tool<z.infer<typeof sendInput>> = {
  name: "messaging_send_whatsapp",
  description:
    "Send a WhatsApp message on the person's behalf to a person or venue a search returned. The person approves the exact text first. A reply, if any, arrives later.",
  input: sendInput,
  kind: "write",
  approval: "always",
  external: true,
  describe: (input, task) => `send to ${targetIn(task, input.target_id)?.label ?? input.target_id} on WhatsApp: "${input.text}"`,
  guard: (input, task) => {
    const target = targetIn(task, input.target_id);
    if (!target) return unknownTarget(input.target_id);
    if (!target.reach.whatsapp) return `${target.label} has no WhatsApp number. Known: ${targetsOf(task).map((t) => t.id).join(", ")}`;
    return undefined;
  },
  async run(input, ctx) {
    const target = targetIn(ctx.task, input.target_id)!;
    const sent = await messaging(ctx).send({ to: target.reach.whatsapp!, text: input.text, idempotencyKey: ctx.idempotencyKey });
    return {
      content: `Sent to ${target.label}. Their reply will arrive as a separate message.`,
      result: { ...sent, to: target.label },
      wait: { for: `${target.label} to reply on WhatsApp`, subscription: { source: "whatsapp", threadId: sent.threadId }, giveUpAfterMs: EXTERNAL_REPLY_GIVE_UP_MS },
    };
  },
  async check(ctx) {
    const found = await messaging(ctx).findSent(ctx.idempotencyKey);
    return found && { content: "Sent.", result: found };
  },
};

export const messagingPack: DomainPack = { name: "messaging", tools: [findContacts, sendWhatsApp] };

export class FakeMessaging implements MessagingService {
  readonly sent = new Map<string, { to: string; text: string; messageId: string; threadId: string }>();
  private n = 0;

  constructor(private contacts: Contact[] = [{ id: "per_tolu", name: "Tolu Ade", whatsapp: "+2348100000001" }]) {}

  async findContacts(_ownerId: string, name: string) {
    return this.contacts.filter((c) => c.name.toLowerCase().includes(name.toLowerCase()));
  }

  async send(input: { to: string; text: string; idempotencyKey: string }) {
    const seen = this.sent.get(input.idempotencyKey);
    if (seen) return { messageId: seen.messageId, threadId: seen.threadId };
    const out = { ...input, messageId: `wamid.${++this.n}`, threadId: `wa:${input.to}` };
    this.sent.set(input.idempotencyKey, out);
    return { messageId: out.messageId, threadId: out.threadId };
  }

  async findSent(idempotencyKey: string) {
    const seen = this.sent.get(idempotencyKey);
    return seen && { messageId: seen.messageId, threadId: seen.threadId };
  }
}
