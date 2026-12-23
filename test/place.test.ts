import { describe, expect, it } from "vitest";
import { COORDS, hereFrom, hereLine } from "../src/core/place";
import { say } from "../src/model/scripted";
import { newTask, setup } from "./helpers";

describe("where the person is (decision 0028)", () => {
  it("keeps a shared location to about 1 km and refuses what isn't a place", () => {
    const at = new Date("2026-12-23T10:00:00Z");
    expect(hereFrom(4.81567, 7.04981, at)).toEqual({ lat: 4.82, lon: 7.05, at: at.toISOString() });
    expect(hereFrom("x", 7, at)).toBeUndefined();
    expect(hereFrom(91, 7, at)).toBeUndefined();
    expect(COORDS.test("4.82,7.05")).toBe(true);
    expect(COORDS.test("Port Harcourt, Nigeria")).toBe(false);
  });

  it("tells the model the area and how to pass it, and says so when nothing was shared", () => {
    const now = new Date("2026-12-23T10:05:00Z");
    const line = hereLine({ lat: 4.82, lon: 7.05, label: "GRA Phase 2, Port Harcourt, Nigeria", at: "2026-12-23T10:00:00Z" }, now);
    expect(line).toContain("near GRA Phase 2, Port Harcourt, Nigeria");
    expect(line).toContain('pass "4.82,7.05"');
    expect(line).toContain("5 min ago");
    expect(hereLine(undefined, now)).toContain("not shared");
  });

  it("reaches the turn note, so 'near me' needs no question", async () => {
    const t = setup({ hereOf: () => ({ lat: 4.82, lon: 7.05, label: "GRA Phase 2, Port Harcourt", at: new Date().toISOString() }) });
    t.model.triage(newTask("Pharmacy", [])).agent((request) => {
      expect(JSON.stringify(request.messages)).toContain("near GRA Phase 2, Port Harcourt");
      return say("Looking.");
    });
    t.send("Find a pharmacy near me");
    await t.harness.settle();
    expect(t.said()).toEqual(["Looking."]);
  });
});
