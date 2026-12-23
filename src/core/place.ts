/**
 * Where the person is, from their own device (decision 0028). Kept to two decimals, about 1 km:
 * enough for places nearby, the weather and a drive, never their front door. Kept as where they
 * are now, never in memory.
 */
export interface Here {
  lat: number;
  lon: number;
  /** "GRA Phase 2, Port Harcourt", when the map could name it. */
  label: string;
  at: string;
}

export const roughly = (n: number) => Math.round(n * 100) / 100;

export function hereFrom(lat: unknown, lon: unknown, at: Date): Omit<Here, "label"> | undefined {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return undefined;
  return { lat: roughly(la), lon: roughly(lo), at: at.toISOString() };
}

/** "4.82,7.03": the form tools take for a place given as coordinates. */
export const COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

export const coordsOf = (here: Here) => `${here.lat},${here.lon}`;

/** The turn note's line about where they are. */
export function hereLine(here: Here | undefined, now: Date): string {
  if (!here) return "Where they are: not shared. If a place is needed and they gave none, ask.";
  const mins = Math.round((now.getTime() - Date.parse(here.at)) / 60_000);
  const ago = mins < 2 ? "just now" : mins < 120 ? `${mins} min ago` : `${Math.round(mins / 60)} h ago`;
  return `Where they are: near ${here.label || "an unnamed place"} (${coordsOf(here)}, to about 1 km, from their device ${ago}). For "near me", "here", "nearby", the weather with no place named, or a drive from where they are, pass "${coordsOf(here)}" as the place. Don't say the coordinates to them; say the area.`;
}
