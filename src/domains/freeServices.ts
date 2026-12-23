import { COORDS } from "../core/place";
import type { RatesService } from "./currency";
import type { MapsService, Place, PlaceKind, Route } from "./maps";
import type { DayForecast, Forecast, WeatherService } from "./weather";

/**
 * Real services that need no key (decision 0023). Each is called with an honest User-Agent and a
 * timeout, and a failure says which service failed rather than inventing an answer.
 */
const USER_AGENT = "mini-harness/1.0 (personal assistant; +https://github.com/Veri5ied/mini-harness)";

async function getJson<T>(url: string, service: string): Promise<T> {
  const res = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`${service} answered ${res.status}`);
  return (await res.json()) as T;
}

/** WMO weather codes, as Open-Meteo returns them, in plain words. */
const WMO: Record<number, string> = {
  0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog",
  51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle",
  61: "light rain", 63: "rain", 65: "heavy rain", 66: "freezing rain", 67: "freezing rain",
  71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains", 80: "light showers", 81: "showers",
  82: "violent showers", 85: "snow showers", 86: "heavy snow showers", 95: "thunderstorms",
  96: "thunderstorms with hail", 99: "thunderstorms with heavy hail",
};

type Geo = { results?: { name: string; latitude: number; longitude: number; country?: string; admin1?: string }[] };

export class OpenMeteoWeather implements WeatherService {
  async forecast(place: string, days: number): Promise<Forecast | undefined> {
    const coords = COORDS.exec(place);
    if (coords) return this.at(Number(coords[1]), Number(coords[2]), "where you are", days);
    const name = place.split(",")[0]!.trim();
    const geo = await getJson<Geo>(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=en`, "Open-Meteo");
    const country = place.split(",").slice(1).join(",").trim().toLowerCase();
    const hit = geo.results?.find((r) => !country || r.country?.toLowerCase().includes(country)) ?? geo.results?.[0];
    if (!hit) return undefined;
    return this.at(hit.latitude, hit.longitude, [hit.name, hit.admin1, hit.country].filter(Boolean).join(", "), days);
  }

  private async at(latitude: number, longitude: number, label: string, days: number): Promise<Forecast> {
    const hit = { latitude, longitude };
    const data = await getJson<{
      daily: { time: string[]; weather_code: number[]; temperature_2m_max: number[]; temperature_2m_min: number[]; precipitation_probability_max?: (number | null)[] };
    }>(
      `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=${days}`,
      "Open-Meteo",
    );
    const d = data.daily;
    const out: DayForecast[] = d.time.map((date, i) => ({
      date,
      summary: WMO[d.weather_code[i]!] ?? "unknown conditions",
      highC: d.temperature_2m_max[i]!,
      lowC: d.temperature_2m_min[i]!,
      rainChance: d.precipitation_probability_max?.[i] ?? null,
    }));
    return { place: label, days: out };
  }
}

/** Daily market rates from open.er-api.com, kept for an hour. */
export class OpenExchangeRates implements RatesService {
  private cache = new Map<string, { at: number; rates: Record<string, number>; asOf: string }>();

  async rate(from: string, to: string) {
    let table = this.cache.get(from);
    if (!table || Date.now() - table.at > 60 * 60_000) {
      const data = await getJson<{ result: string; rates?: Record<string, number>; time_last_update_utc?: string }>(`https://open.er-api.com/v6/latest/${from}`, "the exchange-rate service");
      if (data.result !== "success" || !data.rates) return undefined;
      table = { at: Date.now(), rates: data.rates, asOf: data.time_last_update_utc ?? "" };
      this.cache.set(from, table);
    }
    const rate = table.rates[to];
    return rate === undefined ? undefined : { rate, asOf: table.asOf };
  }
}

/**
 * Place names through Nominatim and car routes through OSRM, both run by the OpenStreetMap
 * community. Their usage policies ask for a real User-Agent and light use: one search a second.
 */
export class OsmMaps implements MapsService {
  private last = 0;

  private async search(params: string): Promise<{ display_name: string; lat: string; lon: string } | undefined> {
    const wait = this.last + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    const hits = await getJson<{ display_name: string; lat: string; lon: string }[]>(
      `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&${params}`,
      "OpenStreetMap search",
    );
    return hits[0];
  }

  /**
   * The map files many areas outside the city they belong to, so "Rumuola, Port Harcourt" finds
   * nothing while "Rumuola" does. When the whole name misses, look for its first part only inside a
   * box around the city named last: never anywhere in the country, where a "GRA Phase 2" in
   * another city would give a wrong route.
   */
  /** A name for a spot on the map, such as "GRA Phase 2, Port Harcourt", for the turn note. */
  async label(lat: number, lon: number): Promise<string> {
    const wait = this.last + 1100 - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    const hit = await getJson<{ address?: Record<string, string> }>(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&lat=${lat}&lon=${lon}`, "OpenStreetMap search");
    const a = hit.address ?? {};
    return [a.suburb ?? a.neighbourhood ?? a.quarter ?? a.village, a.city ?? a.town ?? a.county, a.country].filter(Boolean).join(", ");
  }

  private async place(query: string): Promise<{ name: string; lat: string; lon: string } | undefined> {
    const coords = COORDS.exec(query);
    if (coords) return { name: "where you are", lat: coords[1]!, lon: coords[2]! };
    const short = (h: { display_name: string; lat: string; lon: string }) => ({ name: h.display_name.split(",").slice(0, 3).join(",").trim(), lat: h.lat, lon: h.lon });
    const whole = await this.search(`q=${encodeURIComponent(query)}`);
    if (whole) return short(whole);
    const parts = query.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length < 2) return undefined;
    const city = await this.search(`q=${encodeURIComponent(parts.slice(1).join(", "))}`);
    if (!city) return undefined;
    const lat = Number(city.lat);
    const lon = Number(city.lon);
    const box = [lon - 0.25, lat + 0.25, lon + 0.25, lat - 0.25].join(",");
    const inCity = await this.search(`q=${encodeURIComponent(parts[0]!)}&viewbox=${box}&bounded=1`);
    return inCity && { ...short(inCity), name: `${parts[0]}, ${parts.slice(1).join(", ")}` };
  }

  async drive(from: string, to: string): Promise<Route | string> {
    const a = await this.place(from);
    if (!a) return `"${from}" wasn't found on the map. Try an area or landmark with the city.`;
    const b = await this.place(to);
    if (!b) return `"${to}" wasn't found on the map. Try an area or landmark with the city.`;
    const data = await getJson<{ code: string; routes?: { distance: number; duration: number }[] }>(
      `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`,
      "the routing service",
    );
    const route = data.routes?.[0];
    if (data.code !== "Ok" || !route) return `There's no road route between ${a.name} and ${b.name}.`;
    return { from: a.name, to: b.name, km: route.distance / 1000, minutes: route.duration / 60 };
  }

  async nearby(near: string, kind: PlaceKind): Promise<Place[] | string> {
    const at = await this.place(near);
    if (!at) return `"${near}" wasn't found on the map. Try an area or landmark with the city.`;
    const tag = kind === "hotel" ? '["tourism"="hotel"]' : kind === "supermarket" ? '["shop"="supermarket"]' : `["amenity"="${kind}"]`;
    const query = `[out:json][timeout:20];nwr${tag}["name"](around:3000,${at.lat},${at.lon});out center 40;`;
    const data = (await overpass(query)) as { elements: { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] };
    const lat0 = Number(at.lat);
    const lon0 = Number(at.lon);
    return data.elements
      .map((e) => {
        const t = e.tags ?? {};
        const lat = e.lat ?? e.center?.lat ?? lat0;
        const lon = e.lon ?? e.center?.lon ?? lon0;
        const address = [t["addr:housenumber"], t["addr:street"], t["addr:suburb"] ?? t["addr:city"]].filter(Boolean).join(" ");
        return { name: t.name ?? "", kind, address, phone: t.phone ?? t["contact:phone"] ?? "", hours: t.opening_hours ?? "", website: t.website ?? t["contact:website"] ?? "", km: kmBetween(lat0, lon0, lat, lon) };
      })
      .sort((a, b) => a.km - b.km)
      .slice(0, 8);
  }
}

/** Overpass runs on volunteer servers that are often busy: try the main one, then a mirror. */
async function overpass(query: string): Promise<unknown> {
  let last = "";
  for (const url of ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "user-agent": USER_AGENT, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(12_000),
      });
      const text = await res.text();
      if (res.ok && text.trimStart().startsWith("{")) return JSON.parse(text);
      last = `answered ${res.status}`;
    } catch (error) {
      last = (error as Error).message;
    }
  }
  throw new Error(`OpenStreetMap places are busy (${last}); try again soon, or search the web`);
}

/** Distance over the earth's surface, in km. */
export function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
