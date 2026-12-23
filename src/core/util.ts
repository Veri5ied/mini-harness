import { createHash, randomUUID } from "node:crypto";

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export const newId = (prefix: string): string => `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

/** JSON with sorted keys, so the same value always has the same text and the same hash. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [key, sortKeys((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

export const hashOf = (value: unknown): string => sha256(canonicalJson(value));

export const addMs = (date: Date, ms: number): Date => new Date(date.getTime() + ms);

export class ConflictError extends Error {}
