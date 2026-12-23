import { z } from "zod";
import type { Target } from "../core/types";
import { DefiniteFailure, type DomainPack, type Tool, serviceOf, targetIn, unknownTarget } from "../tools/tool";

export interface Venue {
  id: string;
  name: string;
  area: string;
  cuisine: string;
  whatsapp: string;
}

export interface DiningService {
  search(query: { area: string; cuisine?: string }): Promise<Venue[]>;
  reserve(input: { venueId: string; date: string; time: string; partySize: number; idempotencyKey: string }): Promise<{ confirmation: string }>;
  findReservation(idempotencyKey: string): Promise<{ confirmation: string } | undefined>;
}

const dining = (ctx: Parameters<Tool["run"]>[1]) => serviceOf<DiningService>(ctx, "dining");
const asTarget = (v: Venue): Target => ({ id: v.id, label: v.name, kind: "venue", reach: { whatsapp: v.whatsapp } });

const searchInput = z.strictObject({
  area: z.string().min(1).describe("Area or neighbourhood, e.g. Victoria Island"),
  cuisine: z.string().describe("Cuisine to filter by, or an empty string for any"),
});

const venuesSearch: Tool<z.infer<typeof searchInput>> = {
  name: "dining_search_venues",
  description: "Find restaurants by area and cuisine. Returns each venue's id. Only venues returned here can be booked or messaged.",
  input: searchInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(input, ctx) {
    const found = await dining(ctx).search({ area: input.area, ...(input.cuisine ? { cuisine: input.cuisine } : {}) });
    return {
      content: found.length ? found.map((v) => `${v.id}: ${v.name} (${v.cuisine}, ${v.area})`).join("\n") : "No venues matched. Try a wider area or no cuisine.",
      targets: found.map(asTarget),
    };
  },
};

const reserveInput = z.strictObject({
  venue_id: z.string(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD"),
  time: z.string().regex(/^\d{2}:\d{2}$/).describe("HH:MM, 24-hour"),
  party_size: z.number().int().min(1).max(20),
});

const reserve: Tool<z.infer<typeof reserveInput>> = {
  name: "dining_reserve",
  description: "Book a table. The person approves the exact booking first, so call it once with the final details, then stop.",
  input: reserveInput,
  kind: "write",
  approval: "always",
  external: true,
  onePerTask: true,
  produces: [{ name: "booking_confirmation", meaning: "a table is booked and the venue gave a confirmation" }],
  describe: (input, task) =>
    `book a table for ${input.party_size} at ${targetIn(task, input.venue_id)?.label ?? input.venue_id} on ${input.date} at ${input.time}`,
  guard: (input, task) => (targetIn(task, input.venue_id, "venue") ? undefined : unknownTarget(input.venue_id)),
  async run(input, ctx) {
    const { confirmation } = await dining(ctx).reserve({
      venueId: input.venue_id,
      date: input.date,
      time: input.time,
      partySize: input.party_size,
      idempotencyKey: ctx.idempotencyKey,
    });
    return { content: `Booked. Confirmation ${confirmation}.`, facts: { booking_confirmation: confirmation }, result: { confirmation } };
  },
  async check(ctx) {
    const found = await dining(ctx).findReservation(ctx.idempotencyKey);
    return found && { content: `Booked. Confirmation ${found.confirmation}.`, facts: { booking_confirmation: found.confirmation }, result: found };
  },
};

export const diningPack: DomainPack = { name: "dining", tools: [venuesSearch, reserve] };

export const SAMPLE_VENUES: Venue[] = [
  { id: "ven_alara", name: "Nok by Alara", area: "Victoria Island", cuisine: "West African", whatsapp: "+2348000000001" },
  { id: "ven_terra", name: "Terra Kulture", area: "Victoria Island", cuisine: "Nigerian", whatsapp: "+2348000000002" },
  { id: "ven_yellow", name: "Yellow Chilli", area: "Lekki", cuisine: "Nigerian", whatsapp: "+2348000000004" },
];

/** Keeps its own dedupe on the idempotency key, as a real provider does. */
export class FakeDining implements DiningService {
  readonly reservations = new Map<string, { venueId: string; date: string; time: string; partySize: number; confirmation: string }>();
  reserveCalls = 0;
  /** Makes the next reservation succeed and then lose its answer, as a timeout would. */
  loseNextAnswer = false;
  /** While true, the service answers every booking with "unavailable": nothing is booked. */
  down = false;
  private n = 0;

  constructor(private venues: Venue[] = SAMPLE_VENUES) {}

  async search(query: { area: string; cuisine?: string }) {
    const area = query.area.toLowerCase();
    const cuisine = query.cuisine?.toLowerCase();
    return this.venues.filter((v) => v.area.toLowerCase().includes(area) && (!cuisine || v.cuisine.toLowerCase().includes(cuisine)));
  }

  async reserve(input: { venueId: string; date: string; time: string; partySize: number; idempotencyKey: string }) {
    this.reserveCalls++;
    if (this.down) throw new DefiniteFailure("the booking service is unavailable right now, so nothing was booked");
    const seen = this.reservations.get(input.idempotencyKey);
    if (seen) return { confirmation: seen.confirmation };
    const confirmation = `CONF-${String(++this.n).padStart(4, "0")}`;
    this.reservations.set(input.idempotencyKey, { ...input, confirmation });
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false;
      throw new Error("timed out waiting for the booking service");
    }
    return { confirmation };
  }

  async findReservation(idempotencyKey: string) {
    const seen = this.reservations.get(idempotencyKey);
    return seen && { confirmation: seen.confirmation };
  }
}
