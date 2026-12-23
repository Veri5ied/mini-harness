import { openDb } from "../src/store/nodeSqlite";
import { ALL_PACKS } from "../src/domains";
import { type FakeServices, fakeServices } from "./fakes";
import { Harness, type HarnessOptions } from "../src/harness";
import { ScriptedModel, json } from "../src/model/scripted";

export class FakeClock {
  constructor(private t = Date.parse("2026-12-23T10:00:00Z")) {}
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t += ms;
  }
}

export const OWNER = "usr_ada";
export const HOUR = 60 * 60_000;

export function setup(options: { timeZoneOf?: (ownerId: string) => string; hereOf?: HarnessOptions["hereOf"] } = {}) {
  const clock = new FakeClock();
  const model = new ScriptedModel();
  const services: FakeServices = fakeServices();
  const harness = new Harness({ db: openDb(":memory:"), model, packs: ALL_PACKS, services, clock, timeZoneOf: options.timeZoneOf ?? (() => "Africa/Lagos"), ...(options.hereOf ? { hereOf: options.hereOf } : {}) });
  let n = 0;
  const send = (text: string) => harness.receiveMessage({ ownerId: OWNER, messageId: `m${++n}`, text });
  const said = () => harness.stores.outbox.forOwner(OWNER).map((m) => m.text);
  const onlyTask = () => {
    const rows = harness.stores.db.all("SELECT id FROM tasks");
    if (rows.length !== 1) throw new Error(`expected one task, found ${rows.length}`);
    return harness.stores.tasks.get(String(rows[0]!.id))!;
  };
  const pendingApproval = () => {
    const row = harness.stores.db.get("SELECT id FROM approvals WHERE decision IS NULL ORDER BY rowid DESC");
    if (!row) throw new Error("no pending approval");
    return String(row.id);
  };
  const approve = (decision: "approved" | "declined" = "approved") =>
    harness.decideApproval({ ownerId: OWNER, approvalId: pendingApproval(), decision });
  return { clock, model, services, harness, send, said, onlyTask, approve, pendingApproval };
}

export const newTask = (title: string, checks: string[]) => json({ decision: "new_task", task_id: "", title, checks, reply: "" });
