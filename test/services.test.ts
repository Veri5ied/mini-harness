import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packsFor } from "../src/domains";
import { FakeWeb } from "./fakes";

describe("real services only (decision 0021)", () => {
  it("offers a domain's tools only when its service is connected", () => {
    // Reminders run on the harness's own database, so they are always there.
    expect(packsFor({}).map((p) => p.name)).toEqual(["reminders", "lists", "calc"]);
    expect(packsFor({ web: new FakeWeb() }).map((p) => p.name)).toEqual(["web", "reminders", "lists", "calc"]);
  });

  it("keeps the stand-ins out of the app: nothing under src imports them", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
    const offenders = files("src").filter((f) => /from "[^"]*test\/|\bFake[A-Z]\w*\b|fakeServices/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
