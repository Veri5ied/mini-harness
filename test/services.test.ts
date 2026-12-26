import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { packsFor } from "../src/domains";
import { call, say } from "../src/model/scripted";
import { WORDS } from "../src/turn/words";
import { FakeWeb } from "./fakes";
import { newTask, setup } from "./helpers";

describe("real services only (decision 0021)", () => {
  it("offers a domain's tools only when its service is connected", () => {
    // Reminders run on the harness's own database, so they are always there.
    expect(packsFor({}).map((p) => p.name)).toEqual(["reminders", "lists", "calc", "chat"]);
    expect(packsFor({ web: new FakeWeb() }).map((p) => p.name)).toEqual(["web", "reminders", "lists", "calc", "chat"]);
  });

  it("keeps the stand-ins out of the app: nothing under src imports them", () => {
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".ts") ? [join(dir, e.name)] : []));
    const offenders = files("src").filter((f) => /from "[^"]*test\/|\bFake[A-Z]\w*\b|fakeServices/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("services connected after start (decision 0026)", () => {
  it("reach the tools: web search picked up once a key is chosen", async () => {
    const t = setup();
    const services = t.services as unknown as Record<string, unknown>;
    // Swapped after the harness started: the tool must run the new one, not the one it began with.
    services.web = { search: async () => Promise.reject(new Error("swapped in after start")) };
    t.model.triage(newTask("Search", [])).agent(call({ name: "web_search", input: { query: "hotels in Port Harcourt" } }), (request) => {
      expect(JSON.stringify(request.messages.at(-1))).toContain("swapped in after start");
      return say("Found some.");
    });
    t.send("Find hotels");
    await t.harness.settle();
    expect(t.said()).toEqual(["Found some."]);
  });
});

describe("why a model didn't answer (decision 0026)", () => {
  it("names a rate limit, a model that can't chat, and empty credits", async () => {
    expect(WORDS.unreachable("OpenRouter 429: z-ai/glm-5.3:free is temporarily rate-limited upstream", "z-ai/glm-5.3:free")).toContain("rate-limited by its provider");
    expect(WORDS.unreachable("OpenRouter 404: google/gemini-3-flash-preview:batch cannot be used with the chat/completions endpoint")).toContain("pick another model");
    expect(WORDS.unreachable("OpenRouter 402: insufficient credits")).toContain("out of credits");
    expect(WORDS.unreachable("fetch failed")).toContain("can't reach my model");
  });
});
