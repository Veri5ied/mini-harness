/**
 * Wall-clock time in a person's time zone. The model writes local times ("2026-12-23T18:00"); code
 * turns them into instants, so no model ever works out an offset.
 */
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export const isTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Minutes east of UTC that `tz` is at `instant`. */
function offsetMinutes(instant: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(instant))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return Math.round((asUtc - Math.floor(instant / 1000) * 1000) / 60_000);
}

/**
 * The instant a local wall-clock time names in `tz`, or undefined when it isn't a valid time there
 * (a malformed string, or an hour skipped by a daylight-saving change).
 */
export function zonedToUtc(local: string, tz: string): Date | undefined {
  const m = LOCAL.exec(local);
  if (!m) return undefined;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  let instant = naive - offsetMinutes(naive, tz) * 60_000;
  instant = naive - offsetMinutes(instant, tz) * 60_000;
  return localOf(new Date(instant), tz) === local ? new Date(instant) : undefined;
}

/** "2026-12-23T18:00" for an instant, in `tz`. */
export function localOf(date: Date, tz: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** "Wednesday 23 December 2026, 18:00" in `tz`, for people and for the model. */
export function spoken(date: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(date)
    .replace(" at ", ", ");
}
