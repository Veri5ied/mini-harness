import { z } from "zod";
import { localOf, spoken, zonedToUtc } from "../core/time";
import { DefiniteFailure, type DomainPack, type Tool, type ToolContext, serviceOf } from "../tools/tool";

export interface Reminder {
  id: string;
  text: string;
  fireAt: string;
}

/**
 * Reminders live in the harness's own database, and the harness sends each one at its time with no
 * model call (decision 0022). It is a built-in service: always connected.
 */
export interface ReminderService {
  set(ownerId: string, input: { text: string; fireAt: Date; key: string; taskId: string }): Reminder;
  find(key: string): Reminder | undefined;
  upcoming(ownerId: string): Reminder[];
  cancel(ownerId: string, id: string): boolean;
}

const reminders = (ctx: ToolContext) => serviceOf<ReminderService>(ctx, "reminders");
const MAX_AHEAD_MS = 366 * 24 * 60 * 60_000;

const setInput = z.strictObject({
  text: z.string().min(1).max(300).describe("What to remind them of, in their words: \"call the hotel about Saturday\""),
  at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    .describe("When, as local wall-clock time in the person's time zone, YYYY-MM-DDTHH:mm, no offset"),
});

const said = (r: Reminder, tz: string) => `${spoken(new Date(r.fireAt), tz)}: ${r.text}`;

const set: Tool<z.infer<typeof setInput>> = {
  name: "reminders_set",
  description:
    "Set a reminder the person gets in this chat at a time they choose. Give the time in their local time, as the turn note shows it. If they gave no time, ask.",
  input: setInput,
  kind: "write",
  approval: "never",
  external: false,
  produces: [{ name: "reminder_set", meaning: "a reminder is saved for the time the person asked" }],
  async run(input, ctx) {
    const fireAt = zonedToUtc(input.at, ctx.timeZone);
    if (!fireAt) throw new DefiniteFailure(`${input.at} isn't a time that exists in ${ctx.timeZone}`);
    const now = ctx.clock.now().getTime();
    if (fireAt.getTime() <= now) throw new DefiniteFailure(`${spoken(fireAt, ctx.timeZone)} has already passed; it is now ${localOf(ctx.clock.now(), ctx.timeZone)}`);
    if (fireAt.getTime() - now > MAX_AHEAD_MS) throw new DefiniteFailure("reminders can be at most a year ahead");
    const r = reminders(ctx).set(ctx.task.ownerId, { text: input.text.trim(), fireAt, key: ctx.idempotencyKey, taskId: ctx.task.id });
    return { content: `Reminder ${r.id} set for ${said(r, ctx.timeZone)}.`, facts: { reminder_set: { id: r.id, at: r.fireAt } }, result: { id: r.id } };
  },
  /** Our own database: the reminder is there under this key or it is not. */
  async check(ctx) {
    const r = reminders(ctx).find(ctx.idempotencyKey);
    return r && { content: `Reminder ${r.id} set for ${said(r, ctx.timeZone)}.`, facts: { reminder_set: { id: r.id, at: r.fireAt } }, result: { id: r.id } };
  },
};

const list: Tool<Record<string, never>> = {
  name: "reminders_list",
  description: "List the person's upcoming reminders, with their ids.",
  input: z.strictObject({}),
  kind: "read",
  approval: "never",
  external: false,
  async run(_input, ctx) {
    const all = reminders(ctx).upcoming(ctx.task.ownerId);
    return { content: all.length ? all.map((r) => `${r.id}: ${said(r, ctx.timeZone)}`).join("\n") : "No upcoming reminders." };
  },
};

const cancelInput = z.strictObject({ id: z.string().describe("The reminder's id, from reminders_list") });

const cancel: Tool<z.infer<typeof cancelInput>> = {
  name: "reminders_cancel",
  description: "Cancel one of the person's upcoming reminders.",
  input: cancelInput,
  kind: "write",
  approval: "never",
  external: false,
  async run(input, ctx) {
    if (!reminders(ctx).cancel(ctx.task.ownerId, input.id)) throw new DefiniteFailure(`${input.id} is not an upcoming reminder of theirs`);
    return { content: `Cancelled ${input.id}.` };
  },
  async check() {
    return undefined;
  },
};

export const remindersPack: DomainPack = { name: "reminders", tools: [set, list, cancel] };
