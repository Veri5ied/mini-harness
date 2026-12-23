import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server";
import { newTask, setup } from "./helpers";
import { say } from "../src/model/scripted";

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
