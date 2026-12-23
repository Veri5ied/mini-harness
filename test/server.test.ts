import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server";
import { newTask, setup } from "./helpers";
import { call, say } from "../src/model/scripted";

describe("the HTTP API", () => {
  const make = () => {
    const t = setup();
    const app = buildServer(t.harness, { owners: { "ada-token": "usr_ada", "bob-token": "usr_bob" }, operatorToken: "ops-token", webhookSecret: "hook" });
    return { t, app };
  };
  const as = (token: string) => ({ authorization: `Bearer ${token}` });

  it("refuses a request without a known token", async () => {
    const { app } = make();
    const none = await app.inject({ method: "POST", url: "/v1/messages", payload: { messageId: "1", text: "hi" } });
    const wrong = await app.inject({ method: "POST", url: "/v1/messages", headers: as("nope"), payload: { messageId: "1", text: "hi" } });
    expect([none.statusCode, wrong.statusCode]).toEqual([401, 401]);
  });

  it("takes the owner from the token, and refuses an owner named in the body", async () => {
    const { t, app } = make();
    const spoof = await app.inject({ method: "POST", url: "/v1/messages", headers: as("bob-token"), payload: { ownerId: "usr_ada", messageId: "1", text: "hi" } });
    expect(spoof.statusCode).toBe(400);
    await app.inject({ method: "POST", url: "/v1/messages", headers: as("bob-token"), payload: { messageId: "1", text: "hi" } });
    expect(t.harness.stores.inbox.pendingKeys()).toEqual(["owner:usr_bob"]);
  });

  it("accepts a message once and flags a repeat", async () => {
    const { app } = make();
    const payload = { messageId: "1", text: "hi" };
    const first = await app.inject({ method: "POST", url: "/v1/messages", headers: as("ada-token"), payload });
    const again = await app.inject({ method: "POST", url: "/v1/messages", headers: as("ada-token"), payload });
    expect([first.statusCode, first.json().duplicate, again.json().duplicate]).toEqual([202, false, true]);
  });

  it("hides one owner's tasks, messages and approvals from another", async () => {
    const { t, app } = make();
    t.model.triage(newTask("Dinner", [])).agent(say("Here you go."));
    t.send("Find dinner");
    await t.harness.settle();
    const task = t.onlyTask();
    const mine = await app.inject({ method: "GET", url: `/v1/tasks/${task.id}`, headers: as("ada-token") });
    const theirs = await app.inject({ method: "GET", url: `/v1/tasks/${task.id}`, headers: as("bob-token") });
    const bobsMessages = await app.inject({ method: "GET", url: "/v1/messages", headers: as("bob-token") });
    expect([mine.statusCode, theirs.statusCode, bobsMessages.json().messages]).toEqual([200, 404, []]);
  });

  it("keeps traces for the operator token only", async () => {
    const { app } = make();
    const owner = await app.inject({ method: "GET", url: "/v1/turns/turn_x/spans", headers: as("ada-token") });
    const operator = await app.inject({ method: "GET", url: "/v1/turns/turn_x/spans", headers: as("ops-token") });
    const asOwner = await app.inject({ method: "POST", url: "/v1/messages", headers: as("ops-token"), payload: { messageId: "1", text: "hi" } });
    expect([owner.statusCode, operator.statusCode, asOwner.statusCode]).toEqual([403, 200, 403]);
  });

  it("rejects a body that does not match", async () => {
    const { app } = make();
    const res = await app.inject({ method: "POST", url: "/v1/messages", headers: as("ada-token"), payload: { messageId: "1" } });
    expect(res.statusCode).toBe(400);
  });

  it("checks a webhook's signature", async () => {
    const { app } = make();
    const payload = JSON.stringify({ threadId: "wa:x", messageId: "in.1", text: "hello" });
    const bad = await app.inject({ method: "POST", url: "/v1/webhooks/whatsapp", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=00" }, payload });
    const signature = `sha256=${createHmac("sha256", "hook").update(payload).digest("hex")}`;
    const good = await app.inject({ method: "POST", url: "/v1/webhooks/whatsapp", headers: { "content-type": "application/json", "x-hub-signature-256": signature }, payload });
    expect([bad.statusCode, good.statusCode, good.json().accepted]).toEqual([401, 200, false]);
  });
});

describe("the visualizer", () => {
  it("serves the page, and keeps its state for the operator in a real deployment", async () => {
    const t = setup();
    const app = buildServer(t.harness, { owners: { "ada-token": "usr_ada" }, operatorToken: "ops-token", ui: "operator" });
    const page = await app.inject({ method: "GET", url: "/ui" });
    const anon = await app.inject({ method: "GET", url: "/v1/ui/state" });
    const owner = await app.inject({ method: "GET", url: "/v1/ui/state", headers: { authorization: "Bearer ada-token" } });
    const ops = await app.inject({ method: "GET", url: "/v1/ui/state", headers: { authorization: "Bearer ops-token" } });
    expect([page.statusCode, page.headers["content-type"], anon.statusCode, owner.statusCode, ops.statusCode]).toEqual([200, "text/html; charset=utf-8", 401, 403, 200]);
  });

  it("shows a turn's chat, task, ledger, timers and spans for one owner", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(
      call({ name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } }),
      call({ name: "dining_reserve", input: { venue_id: "ven_alara", date: "2026-12-24", time: "19:00", party_size: 2 } }),
    );
    t.send("Book dinner");
    await t.harness.settle();
    const app = buildServer(t.harness, { owners: {}, ui: "public" });
    const s = (await app.inject({ method: "GET", url: "/v1/ui/state?owner=usr_ada" })).json();
    expect(s.chat.map((m: { from: string }) => m.from)).toEqual(["person", "kid"]);
    expect(s.chat[1].approvalId).toMatch(/^apr_/);
    expect(s.tasks[0]).toMatchObject({ title: "Dinner", state: "waiting", targets: ["Nok by Alara (venue)", "Terra Kulture (venue)"] });
    expect(s.actions[0]).toMatchObject({ tool: "dining_reserve", state: "proposed" });
    expect(s.timers).toHaveLength(1);
    expect(s.turns[0].spans.map((x: { name: string }) => x.name)).toContain("execute_tool dining_reserve");
    expect(s.running).toEqual([]);
    expect(s.model).toBe(t.model.name);
    const story = s.story as { kind: string; purpose?: string; triage?: unknown; calls?: unknown[]; name?: string; state?: string; result?: string }[];
    expect(story.map((i) => i.kind)).toEqual(["person", "turn", "model", "model", "tool", "model", "tool", "kid"]);
    expect(story[2]).toMatchObject({ purpose: "triage", triage: { decision: "new_task", taskTitle: "Dinner" } });
    expect(story[3]).toMatchObject({ purpose: "agent", calls: [{ name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } }] });
    expect(story[4]!.result).toContain("Nok by Alara");
    expect(story[6]).toMatchObject({ name: "dining_reserve", state: "proposed" });

    // A second turn: the k-th call of the task still shows the k-th thing the model said.
    t.model.agent(say("Booked."));
    const approvalId = s.chat[1].approvalId as string;
    t.harness.decideApproval({ ownerId: "usr_ada", approvalId, decision: "approved" });
    await t.harness.settle();
    const after = (await app.inject({ method: "GET", url: "/v1/ui/state?owner=usr_ada" })).json().story as { kind: string; purpose?: string; said?: string; calls?: { name: string }[] }[];
    const agentCalls = after.filter((i) => i.kind === "model" && i.purpose === "agent");
    expect(agentCalls.map((i) => i.said ?? i.calls?.[0]?.name)).toEqual(["dining_search_venues", "dining_reserve", "Booked."]);
  });
});
