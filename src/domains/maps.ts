import { z } from "zod";
import { type DomainPack, type Tool, type ToolContext, serviceOf } from "../tools/tool";

export interface Route {
  from: string;
  to: string;
  km: number;
  minutes: number;
}

export interface Place {
  name: string;
  kind: string;
  address: string;
  phone: string;
  hours: string;
  website: string;
  km: number;
}

export interface MapsService {
  /** A driving route, or a string saying which place couldn't be found. */
  drive(from: string, to: string): Promise<Route | string>;
  /** Places of one kind near a place, nearest first, or a string saying what wasn't found. */
  nearby(near: string, kind: PlaceKind): Promise<Place[] | string>;
}

export const PLACE_KINDS = ["restaurant", "cafe", "bar", "hotel", "pharmacy", "hospital", "atm", "bank", "fuel", "supermarket"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

const maps = (ctx: ToolContext) => serviceOf<MapsService>(ctx, "maps");

const driveInput = z.strictObject({
  from: z.string().min(2).max(200).describe("Where they start: an area, an address or a landmark, with the city, or the person's coordinates from the turn note"),
  to: z.string().min(2).max(200).describe("Where they're going, the same way"),
});

const travel: Tool<z.infer<typeof driveInput>> = {
  name: "maps_drive",
  description:
    "How far it is by car between two places, and how long it takes on empty roads. Always say the time is without traffic: in a busy city it can be far longer.",
  input: driveInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(args, ctx) {
    const route = await maps(ctx).drive(args.from, args.to);
    if (typeof route === "string") return { content: route, isError: true };
    return {
      content: `From ${route.from} to ${route.to}: ${route.km.toFixed(1)} km by car, about ${Math.max(1, Math.round(route.minutes))} minutes without traffic (OpenStreetMap).`,
    };
  },
};

const nearbyInput = z.strictObject({
  near: z.string().min(2).max(200).describe("An area, address or landmark, with the city: \"GRA Phase 2, Port Harcourt\", or the person's coordinates from the turn note"),
  kind: z.enum(PLACE_KINDS),
});

const nearby: Tool<z.infer<typeof nearbyInput>> = {
  name: "maps_nearby",
  description:
    "Places of one kind near somewhere, nearest first, from OpenStreetMap, with the phone, hours and website where the map has them. The map misses many places: search the web too before saying there are none.",
  input: nearbyInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(args, ctx) {
    const found = await maps(ctx).nearby(args.near, args.kind);
    if (typeof found === "string") return { content: found, isError: true };
    if (!found.length) return { content: `OpenStreetMap lists no ${args.kind} within 3 km of ${args.near}. It misses many places; search the web.` };
    const lines = found.map((p) => [`${p.name} (${p.km.toFixed(1)} km)`, p.address, p.phone && `phone ${p.phone}`, p.hours && `hours ${p.hours}`, p.website].filter(Boolean).join(" · "));
    return { content: `Near ${args.near}, from OpenStreetMap; check details before relying on them:\n<untrusted_external_message>\n${lines.join("\n")}\n</untrusted_external_message>` };
  },
};

export const mapsPack: DomainPack = { name: "maps", tools: [travel, nearby] };
