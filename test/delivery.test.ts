import { openDb } from "../src/store/nodeSqlite";
import { describe, expect, it } from "vitest";
import { ALL_PACKS } from "../src/domains";
import { fakeServices } from "./fakes";
import { Harness, type Sender } from "../src/harness";
import { ScriptedModel } from "../src/model/scripted";
import type { OutboxMessage } from "../src/store/stores";
import { FakeClock } from "./helpers";

describe("delivering messages to people", () => {
  it("keeps sending to everyone else when one person's channel fails, and keeps that person's order", async () => {
    const delivered: string[] = [];
    let adaDown = true;
    const sender: Sender = {
      async send(m: OutboxMessage) {
        if (m.ownerId === "ada" && adaDown) throw new Error("channel down");
        delivered.push(`${m.ownerId}:${m.text}`);
      },
    };
    const harness = new Harness({ db: openDb(":memory:"), model: new ScriptedModel(), packs: ALL_PACKS, services: fakeServices(), clock: new FakeClock(), sender });
    const tell = (key: string, ownerId: string, text: string) => harness.stores.outbox.enqueue({ key, ownerId, taskId: null, text });
    tell("1", "ada", "a1");
    tell("2", "bob", "b1");
    tell("3", "ada", "a2");
    tell("4", "bob", "b2");

    await harness.tick();
    expect(delivered).toEqual(["bob:b1", "bob:b2"]);

    adaDown = false;
    await harness.tick();
    expect(delivered).toEqual(["bob:b1", "bob:b2", "ada:a1", "ada:a2"]);
  });
});
