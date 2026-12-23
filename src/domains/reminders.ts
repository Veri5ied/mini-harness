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
  date: z.string().max(20).describe('"today", "tomorrow", a weekday such as "friday" (the next one), or YYYY-MM-DD. Empty when in_minutes is used.'),
  time: z.string().max(5).describe("24-hour HH:mm in the person's own time, such as 18:00. Empty when in_minutes is used."),
  in_minutes: z.number().int().min(0).max(527_040).describe("For \"in 20 minutes\": the minutes from now. Otherwise 0."),
});

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** The instant the person meant, worked out in code from their own words and time zone. */
export function whenOf(input: { date: string; time: string; in_minutes: number }, now: Date, tz: string): Date | string {
  if (input.in_minutes > 0) return new Date(now.getTime() + input.in_minutes * 60_000);
  const time = input.time.trim();
  if (!/^\d{1,2}:\d{2}$/.test(time)) return `give the time as HH:mm, such as 18:00, or use in_minutes`;
  const [h, m] = time.split(":").map(Number) as [number, number];
  if (h > 23 || m > 59) return `${time} isn't a time of day`;
  const today = localOf(now, tz).slice(0, 10);
  const day = input.date.trim().toLowerCase() || "today";
  const plusDays = (n: number) => localOf(new Date(Date.parse(`${today}T12:00:00Z`) + n * 24 * 60 * 60_000), "UTC").slice(0, 10);
  let date: string | undefined;
  if (day === "today") date = today;
  else if (day === "tomorrow") date = plusDays(1);
  else if (WEEKDAYS.includes(day)) {
    const from = new Date(`${today}T12:00:00Z`).getUTCDay();
    date = plusDays(((WEEKDAYS.indexOf(day) - from + 7) % 7) || 7);
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(day)) date = day;
  if (!date) return `give the date as today, tomorrow, a weekday or YYYY-MM-DD, not "${input.date}"`;
  const local = `${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  return zonedToUtc(local, tz) ?? `${local} isn't a time that exists in ${tz}`;
}

const said = (r: Reminder, tz: string) => `${spoken(new Date(r.fireAt), tz)}: ${r.text}`;

const set: Tool<z.infer<typeof setInput>> = {
  name: "reminders_set",
  description:
    "Set a reminder the person gets in this chat at a time they choose. Their time zone and today's date are known: never ask for either. Pass their words (\"tomorrow\", \"friday\", \"18:00\", or in_minutes) and the harness works out the time. A reminder contacts no one; it only reminds them. Ask only if they gave no time at all.",
  input: setInput,
  kind: "write",
  approval: "never",
  external: false,
  produces: [{ name: "reminder_set", meaning: "a reminder is saved for the time the person asked" }],
  async run(input, ctx) {
    const fireAt = whenOf(input, ctx.clock.now(), ctx.timeZone);
    if (typeof fireAt === "string") throw new DefiniteFailure(fireAt);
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
