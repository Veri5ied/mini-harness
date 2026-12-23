import { z } from "zod";
import { type DomainPack, type Tool, serviceOf } from "../tools/tool";

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
}

export interface CalendarService {
  list(ownerId: string, from: string, to: string): Promise<CalendarEvent[]>;
  create(ownerId: string, input: { title: string; start: string; end: string; idempotencyKey: string }): Promise<CalendarEvent>;
  find(idempotencyKey: string): Promise<CalendarEvent | undefined>;
}

const calendar = (ctx: Parameters<Tool["run"]>[1]) => serviceOf<CalendarService>(ctx, "calendar");
const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/).describe("ISO 8601 date and time, e.g. 2026-12-24T19:00");

const listInput = z.strictObject({ from: iso, to: iso });

const listEvents: Tool<z.infer<typeof listInput>> = {
  name: "calendar_list_events",
  description: "List the person's calendar events between two times, to find when they are free.",
  input: listInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(input, ctx) {
    const events = await calendar(ctx).list(ctx.task.ownerId, input.from, input.to);
    return { content: events.length ? events.map((e) => `${e.start} to ${e.end}: ${e.title}`).join("\n") : "Nothing in that time." };
  },
};

const createInput = z.strictObject({ title: z.string().min(1).max(200), start: iso, end: iso });

const createEvent: Tool<z.infer<typeof createInput>> = {
  name: "calendar_create_event",
  description: "Add an event to the person's calendar. The person approves the exact event first.",
  input: createInput,
  kind: "write",
  approval: "always",
  external: false,
  produces: [{ name: "calendar_event", meaning: "an event is on the person's calendar" }],
  describe: (input) => `add "${input.title}" to your calendar, ${input.start} to ${input.end}`,
  guard: (input) => (input.end > input.start ? undefined : "The event must end after it starts."),
  async run(input, ctx) {
    const event = await calendar(ctx).create(ctx.task.ownerId, { ...input, idempotencyKey: ctx.idempotencyKey });
    return { content: `Added "${event.title}".`, facts: { calendar_event: event.id }, result: { eventId: event.id } };
  },
  async check(ctx) {
    const event = await calendar(ctx).find(ctx.idempotencyKey);
    return event && { content: `Added "${event.title}".`, facts: { calendar_event: event.id }, result: { eventId: event.id } };
  },
};

export const calendarPack: DomainPack = { name: "calendar", tools: [listEvents, createEvent] };

export class FakeCalendar implements CalendarService {
  readonly events = new Map<string, CalendarEvent & { ownerId: string }>();
  private n = 0;

  async list(ownerId: string, from: string, to: string) {
    return [...this.events.values()].filter((e) => e.ownerId === ownerId && e.start < to && e.end > from);
  }

  async create(ownerId: string, input: { title: string; start: string; end: string; idempotencyKey: string }) {
    const seen = this.events.get(input.idempotencyKey);
    if (seen) return seen;
    const event = { id: `evt_${++this.n}`, ownerId, title: input.title, start: input.start, end: input.end };
    this.events.set(input.idempotencyKey, event);
    return event;
  }

  async find(idempotencyKey: string) {
    return this.events.get(idempotencyKey);
  }
}
