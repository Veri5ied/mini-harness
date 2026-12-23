import type { CalendarEvent, CalendarService } from "../src/domains/calendar";
import type { DiningService, Venue } from "../src/domains/dining";
import type { Contact, MessagingService } from "../src/domains/messaging";
import type { Page, PageService } from "../src/domains/page";
import type { WebResults, WebService } from "../src/domains/web";
import { DefiniteFailure, type Services } from "../src/tools/tool";

/**
 * Stand-ins for the services, for tests and evals only (decision 0021). The app never loads
 * these: it gets a domain's tools only when that domain's real service is connected.
 */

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

export class FakeWeb implements WebService {
  readonly queries: string[] = [];
  results: WebResults = {
    summary: "A fake search result: the real web is not used here.",
    sources: [{ title: "Example page", url: "https://example.com", excerpt: "Nothing real." }],
  };

  async search(query: string): Promise<WebResults> {
    this.queries.push(query);
    return this.results;
  }
}

/** Serves pages from a map, so tests need no network. */
export class FakePages implements PageService {
  readonly reads: string[] = [];
  pages = new Map<string, Page>();

  async read(url: string): Promise<Page> {
    this.reads.push(url);
    const page = this.pages.get(url);
    if (!page) throw new DefiniteFailure("the site answered 404");
    return page;
  }
}

export interface FakeServices extends Services {
  dining: FakeDining;
  messaging: FakeMessaging;
  calendar: FakeCalendar;
  web: FakeWeb;
  page: FakePages;
  weather: FakeWeather;
  currency: FakeRates;
  maps: FakeMaps;
}

export const fakeServices = (): FakeServices => ({
  dining: new FakeDining(),
  messaging: new FakeMessaging(),
  calendar: new FakeCalendar(),
  web: new FakeWeb(),
  page: new FakePages(),
  weather: new FakeWeather(),
  currency: new FakeRates(),
  maps: new FakeMaps(),
});

/** A forecast, a rate and a map, all fixed, for tests that must not touch the network. */
export class FakeWeather {
  asked: string[] = [];
  async forecast(place: string, days: number) {
    this.asked.push(place);
    if (place.startsWith("Nowhere")) return undefined;
    return {
      place: "Port Harcourt, Rivers State, Nigeria",
      days: Array.from({ length: days }, (_, i) => ({ date: `2026-12-${23 + i}`, summary: "showers", highC: 32.4, lowC: 23.6, rainChance: 80 })),
    };
  }
}

export class FakeRates {
  async rate(from: string, to: string) {
    return from === "USD" && to === "NGN" ? { rate: 1398.160694, asOf: "Wed, 23 Dec 2026" } : undefined;
  }
}

export class FakeMaps {
  async drive(from: string, to: string) {
    return to.startsWith("Nowhere") ? `"${to}" wasn't found on the map.` : { from, to, km: 8.9, minutes: 8.6 };
  }
  async nearby(near: string, kind: string) {
    return [{ name: "Medplus", kind, address: "Aba Road", phone: "+234 800 000 0000", hours: "Mo-Sa 08:00-21:00", website: "", km: 0.7 }];
  }
}
