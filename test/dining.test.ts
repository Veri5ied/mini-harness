import { describe, expect, it } from "vitest";
import { call, say } from "../src/model/scripted";
import { HOUR, newTask, setup } from "./helpers";

const search = call({ name: "dining_search_venues", input: { area: "Victoria Island", cuisine: "" } });
const reserve = call({ name: "dining_reserve", input: { venue_id: "ven_alara", date: "2026-12-24", time: "19:00", party_size: 2 } });

describe("booking a table", () => {
  it("asks first, books once on approval, and closes as done only with a confirmation", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner for two tomorrow", ["booking_confirmation"])).agent(search, reserve, say("Your table at Nok by Alara is booked for 7pm."));
    t.send("Book dinner for two tomorrow at 7 on the Island");

    await t.harness.settle();
    expect(t.services.dining.reserveCalls).toBe(0);
    expect(t.onlyTask().state).toBe("waiting");
    expect(t.said()).toEqual([expect.stringMatching(/^Can I book a table for 2 at Nok by Alara on 2026-12-24 at 19:00\?/)]);

    t.approve();
    await t.harness.settle();

    expect(t.services.dining.reserveCalls).toBe(1);
    expect(t.onlyTask()).toMatchObject({ state: "done", facts: { booking_confirmation: "CONF-0001" } });
    expect(t.said().slice(1)).toEqual([
      "Done: book a table for 2 at Nok by Alara on 2026-12-24 at 19:00.",
      "Your table at Nok by Alara is booked for 7pm.",
    ]);
  });

  it("books once when the approval is sent twice", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(search, reserve, say("Booked."));
    t.send("Book dinner");
    await t.harness.settle();
    const id = t.pendingApproval();
    t.approve();
    expect(t.harness.decideApproval({ ownerId: "usr_ada", approvalId: id, decision: "approved" })).toMatchObject({ added: false });
    await t.harness.settle();
    expect(t.services.dining.reserveCalls).toBe(1);
  });

  it("checks a booking whose answer was lost, and never books it again", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(search, reserve, say("Booked."));
    t.send("Book dinner");
    await t.harness.settle();
    t.services.dining.loseNextAnswer = true;
    t.approve();
    await t.harness.settle();

    expect(t.onlyTask()).toMatchObject({ state: "waiting", wait: { kind: "reconcile" } });
    expect(t.said().at(-1)).toBe("I'm checking whether the last step went through before I do anything else.");

    t.clock.advance(61_000);
    await t.harness.settle();

    expect(t.services.dining.reserveCalls).toBe(1);
    expect(t.onlyTask()).toMatchObject({ state: "done", facts: { booking_confirmation: "CONF-0001" } });
    expect(t.said().slice(-2)).toEqual(["Done: book a table for 2 at Nok by Alara on 2026-12-24 at 19:00.", "Booked."]);
  });

  it("gives up when the approval is never answered, and never books", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(search, reserve);
    t.send("Book dinner");
    await t.harness.settle();
    t.clock.advance(25 * HOUR);
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("failed");
    expect(t.said().at(-1)).toBe(`I couldn't finish "Dinner": I didn't hear back in time (waiting for your answer).`);

    t.approve();
    await t.harness.settle();
    expect(t.services.dining.reserveCalls).toBe(0);
  });

  it("refuses a venue no search returned, whatever the model asks", async () => {
    const t = setup();
    t.model
      .triage(newTask("Dinner", ["booking_confirmation"]))
      .agent(call({ name: "dining_reserve", input: { venue_id: "ven_evil", date: "2026-12-24", time: "19:00", party_size: 2 } }), say("I couldn't book."), say("Still couldn't."));
    t.send("Book dinner");
    await t.harness.settle();
    const results = JSON.stringify(t.model.requests.find((r) => JSON.stringify(r.messages).includes("tool_result"))?.messages);
    expect(results).toContain("is not something a search returned");
    expect(t.harness.stores.db.all("SELECT * FROM approvals")).toHaveLength(0);
  });

  it("ends as cancelled, in the model's words, when the person declines", async () => {
    const t = setup();
    t.model.triage(newTask("Dinner", ["booking_confirmation"])).agent(search, reserve, say("Okay, I won't book it."));
    t.send("Book dinner");
    await t.harness.settle();
    t.approve("declined");
    await t.harness.settle();
    expect(t.onlyTask().state).toBe("cancelled");
    expect(t.said().at(-1)).toBe("Okay, I won't book it.");
    expect(t.services.dining.reserveCalls).toBe(0);
  });
});
