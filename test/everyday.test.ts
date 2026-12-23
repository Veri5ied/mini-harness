import { describe, expect, it } from "vitest";
import { evaluate } from "../src/domains/calc";
import { kmBetween } from "../src/domains/freeServices";
import { nextTime } from "../src/domains/reminders";
import { call, say } from "../src/model/scripted";
import { HOUR, OWNER, newTask, setup } from "./helpers";

/** The tools that need no account (decision 0023). */

const toolResult = (request: { messages: unknown[] }) => JSON.stringify(request.messages.at(-1));

describe("the calculator", () => {
  it("works sums out exactly, with brackets, powers, percentages and thousands", () => {
    expect(evaluate("(45000 + 12500) * 1.075 / 4")).toBeCloseTo(15453.125);
    expect(evaluate("15% of 42000")).toBe(6300);
    expect(evaluate("2^10 - 24")).toBe(1000);
    expect(evaluate("1,250,000 / 5")).toBe(250000);
    expect(evaluate("-3 + 10 × 2")).toBe(17);
  });

  it("runs no code and says what it can't read", () => {
    expect(() => evaluate("process.exit(1)")).toThrow("can't work that out");
    expect(() => evaluate("(1 + 2")).toThrow("not closed");
    expect(() => evaluate("4 / 0")).toThrow("division by zero");
  });

  it("gives the model the answer worked out in code", async () => {
    const t = setup();
    t.model
      .triage(newTask("Split the bill", []))
      .agent(call({ name: "calc_evaluate", input: { expression: "84500 / 3" } }), (request) => {
        expect(toolResult(request)).toContain("84500 / 3 = 28,166.666667");
        return say("That's ₦28,166.67 each.");
      });
    t.send("Split ₦84,500 between 3 of us");
    await t.harness.settle();
    expect(t.said()).toEqual(["That's ₦28,166.67 each."]);
  });
});

describe("weather, money and maps", () => {
  it("reads a forecast day by day", async () => {
    const t = setup();
    t.model
      .triage(newTask("Weather", []))
      .agent(call({ name: "weather_forecast", input: { place: "Port Harcourt, Nigeria", days: 2 } }), (request) => {
        expect(toolResult(request)).toContain("2026-12-24: showers, 24–32°C, 80% chance of rain");
        return say("Showers both days.");
      });
    t.send("Will it rain in Port Harcourt?");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
  });

  it("converts money in code and says the rate is the market rate", async () => {
    const t = setup();
    t.model
      .triage(newTask("Convert", []))
      .agent(call({ name: "currency_convert", input: { amount: 250, from: "usd", to: "NGN" } }), (request) => {
        expect(toolResult(request)).toContain("USD 250.00 = NGN 349,540.17 at 1 USD = 1398.160694 NGN (market rate");
        return call({ name: "currency_convert", input: { amount: 10, from: "XYZ", to: "NGN" } });
      }, (request) => {
        expect(toolResult(request)).toContain("isn't a currency code");
        return say("About ₦349,540.");
      });
    t.send("How much is $250 in naira?");
    await t.harness.settle();
    expect(t.said()).toEqual(["About ₦349,540."]);
  });

  it("gives a drive without traffic, and places fenced as untrusted", async () => {
    const t = setup();
    t.model
      .triage(newTask("Pharmacy", []))
      .agent(call({ name: "maps_nearby", input: { near: "GRA Phase 2, Port Harcourt", kind: "pharmacy" } }), (request) => {
        expect(toolResult(request)).toContain("<untrusted_external_message>");
        expect(toolResult(request)).toContain("Medplus (0.7 km)");
        return call({ name: "maps_drive", input: { from: "Rumuola, Port Harcourt", to: "Aba Road, Port Harcourt" } });
      }, (request) => {
        expect(toolResult(request)).toContain("8.9 km by car, about 9 minutes without traffic");
        return say("Medplus on Aba Road, about 9 minutes away.");
      });
    t.send("Find a pharmacy near GRA Phase 2");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("done");
  });

  it("measures distance over the earth", () => {
    expect(kmBetween(4.8156, 7.0498, 4.7774, 7.0134)).toBeCloseTo(5.85, 1);
  });
});

describe("lists", () => {
  it("adds once, shows, and takes items off, for this person only", async () => {
    const t = setup();
    t.model
      .triage(newTask("Shopping", ["list_updated"]))
      .agent(call({ name: "lists_add", input: { list: "Shopping list", items: ["rice", "tomatoes", "Rice"] } }), (request) => {
        expect(toolResult(request)).toContain("It now has: rice; tomatoes.");
        return say("Added.");
      })
      .triage(newTask("Bought rice", []))
      .agent(call({ name: "lists_remove", input: { list: "shopping", items: ["RICE"] } }), call({ name: "lists_show", input: { list: "shopping" } }), (request) => {
        expect(toolResult(request)).toContain("- tomatoes");
        expect(toolResult(request)).not.toContain("- rice");
        return say("Just tomatoes left.");
      });
    t.send("Add rice and tomatoes to my shopping list");
    await t.harness.settle();
    t.send("I bought the rice, what's left?");
    await t.harness.settle();
    expect(t.said()).toEqual(["Added.", "Just tomatoes left."]);
    expect(t.harness.stores.lists.show("someone-else", "shopping")).toEqual([]);
    expect(t.harness.stores.lists.show(OWNER, "shopping")).toEqual(["tomatoes"]);
  });
});

describe("repeating reminders", () => {
  it("keeps the local time across days, skips weekends, and moves on after each send", async () => {
    const lagos = "Africa/Lagos";
    const fri = new Date("2026-12-25T07:00:00Z"); // Friday 08:00 in Lagos
    expect(nextTime(fri, "weekdays", lagos, fri)).toEqual(new Date("2026-12-28T07:00:00Z"));
    expect(nextTime(fri, "daily", lagos, fri)).toEqual(new Date("2026-12-26T07:00:00Z"));
    expect(nextTime(fri, "weekly", lagos, fri)).toEqual(new Date("2027-01-01T07:00:00Z"));
    // New York's 08:00 stays 08:00 when the clocks change in March.
    const ny = new Date("2027-03-13T13:00:00Z");
    expect(nextTime(ny, "daily", "America/New_York", ny)).toEqual(new Date("2027-03-14T12:00:00Z"));
    // Times missed while the harness was down are skipped, not sent in a burst.
    expect(nextTime(fri, "daily", lagos, new Date("2026-12-30T09:00:00Z"))).toEqual(new Date("2026-12-31T07:00:00Z"));
  });

  it("sends a daily reminder each day, once", async () => {
    const t = setup();
    t.model
      .triage(newTask("Daily", ["reminder_set"]))
      .agent(call({ name: "reminders_set", input: { text: "drink water", date: "today", time: "12:00", in_minutes: 0, repeat: "daily" } }), say("Every day at noon."));
    t.send("Remind me every day at noon to drink water");
    await t.harness.settle();
    for (let day = 0; day < 2; day++) {
      t.clock.advance(24 * HOUR);
      await t.harness.tick();
      await t.harness.tick();
    }
    expect(t.said().filter((s) => s.includes("drink water"))).toEqual(["⏰ Reminder: drink water", "⏰ Reminder: drink water"]);
    expect(t.harness.stores.reminders.upcoming(OWNER)).toHaveLength(1);
  });
});

describe("when the clock next has work (decision 0025)", () => {
  it("names the next reminder, and nothing at all once every message is answered", async () => {
    const t = setup();
    expect(t.harness.nextWake()).toBeUndefined();
    t.model
      .triage(newTask("Reminder", ["reminder_set"]))
      .agent(call({ name: "reminders_set", input: { text: "call Ada", date: "today", time: "18:00", in_minutes: 0, repeat: "none" } }), say("Set."));
    t.send("Remind me at 6pm to call Ada");
    expect(t.harness.nextWake()).toEqual(t.clock.now());
    await t.harness.settle();
    expect(t.harness.nextWake()).toEqual(new Date("2026-12-23T17:00:00Z"));
    t.clock.advance(8 * HOUR);
    await t.harness.tick();
    expect(t.harness.nextWake()).toBeUndefined();
  });
});
