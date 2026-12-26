import type {
  Action,
  ActionState,
  Approval,
  InboxItem,
  InboxKind,
  MemoryFact,
  MessageParam,
  Task,
  TaskState,
  Wait,
} from "../core/types";
import { type Clock, ConflictError, addMs, newId } from "../core/util";
import { type Db, type Row, json, parse } from "./db";
import { ThreadStore } from "./thread";

const iso = (clock: Clock) => clock.now().toISOString();

// ---------- tasks ----------

const taskOf = (row: Row): Task => ({
  id: String(row.id),
  ownerId: String(row.owner_id),
  title: String(row.title),
  state: row.state as TaskState,
  checks: parse<string[]>(row.checks),
  facts: parse<Record<string, unknown>>(row.facts),
  wait: row.wait == null ? null : parse<Wait>(row.wait),
  sendBacks: Number(row.send_backs),
  revision: Number(row.revision),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});

export type TaskPatch = Partial<Pick<Task, "state" | "facts" | "wait" | "sendBacks">>;

export class TaskStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  create(input: { ownerId: string; title: string; checks: string[] }): Task {
    const id = newId("task");
    const now = iso(this.clock);
    this.db.run(
      `INSERT INTO tasks (id, owner_id, title, state, checks, facts, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, '{}', ?, ?)`,
      id,
      input.ownerId,
      input.title,
      json(input.checks),
      now,
      now,
    );
    return this.get(id)!;
  }

  get(id: string): Task | undefined {
    const row = this.db.get("SELECT * FROM tasks WHERE id = ?", id);
    return row && taskOf(row);
  }

  open(ownerId: string): Task[] {
    return this.db
      .all("SELECT * FROM tasks WHERE owner_id = ? AND state IN ('active','waiting') ORDER BY created_at", ownerId)
      .map(taskOf);
  }

  /** Tasks left active: a turn crashed in the middle of them (decision 0003). */
  active(): Task[] {
    return this.db.all("SELECT * FROM tasks WHERE state = 'active'").map(taskOf);
  }

  /** Optimistic update: refused if someone changed the task since `revision`. */
  update(task: Task, patch: TaskPatch): Task {
    const next = { ...task, ...patch };
    const { changes } = this.db.run(
      `UPDATE tasks SET state = ?, facts = ?, wait = ?, send_backs = ?, revision = revision + 1, updated_at = ?
       WHERE id = ? AND revision = ?`,
      next.state,
      json(next.facts),
      next.wait == null ? null : json(next.wait),
      next.sendBacks,
      iso(this.clock),
      task.id,
      task.revision,
    );
    if (changes !== 1) throw new ConflictError(`task ${task.id} changed since revision ${task.revision}`);
    return this.get(task.id)!;
  }

  addFacts(taskId: string, facts: Record<string, unknown>): Task {
    const task = this.get(taskId)!;
    return this.update(task, { facts: { ...task.facts, ...facts } });
  }
}

// ---------- conversation ----------

export type ConversationEntry =
  | { kind: "message"; message: MessageParam }
  /** Stands in for every message before it when the model reads the task (decision 0029). */
  | { kind: "summary"; message: MessageParam }
  | { kind: "event"; event: Record<string, unknown> };

export class ConversationStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  append(taskId: string, entry: ConversationEntry): number {
    return this.db.tx(() => {
      const row = this.db.get("SELECT COALESCE(MAX(seq), 0) AS last FROM conversation WHERE task_id = ?", taskId);
      const seq = Number(row?.last ?? 0) + 1;
      const body = entry.kind === "event" ? entry.event : entry.message;
      this.db.run(
        "INSERT INTO conversation (task_id, seq, kind, body, created_at) VALUES (?, ?, ?, ?, ?)",
        taskId,
        seq,
        entry.kind,
        json(body),
        iso(this.clock),
      );
      return seq;
    });
  }

  /** The model's view: every saved message, in order, exactly as saved, from the last summary on. */
  messages(taskId: string): MessageParam[] {
    return this.db
      .all(
        `SELECT body FROM conversation WHERE task_id = ? AND kind IN ('message', 'summary')
           AND seq >= COALESCE((SELECT MAX(seq) FROM conversation WHERE task_id = ? AND kind = 'summary'), 0) ORDER BY seq`,
        taskId,
        taskId,
      )
      .map((row) => parse<MessageParam>(row.body));
  }

  /** Every message ever saved for the task, whatever has been summarized since. */
  allMessages(taskId: string): MessageParam[] {
    return this.db
      .all("SELECT body FROM conversation WHERE task_id = ? AND kind = 'message' ORDER BY seq", taskId)
      .map((row) => parse<MessageParam>(row.body));
  }

  events(taskId: string): Record<string, unknown>[] {
    return this.db
      .all("SELECT body FROM conversation WHERE task_id = ? AND kind = 'event' ORDER BY seq", taskId)
      .map((row) => parse<Record<string, unknown>>(row.body));
  }

  count(taskId: string): number {
    return Number(this.db.get("SELECT COUNT(*) AS n FROM conversation WHERE task_id = ?", taskId)?.n ?? 0);
  }
}

// ---------- inbox ----------

const inboxOf = (row: Row): InboxItem => ({
  id: String(row.id),
  ownerId: String(row.owner_id),
  taskId: row.task_id == null ? null : String(row.task_id),
  kind: row.kind as InboxKind,
  body: parse<Record<string, unknown>>(row.body),
  dedupeKey: String(row.dedupe_key),
  receivedAt: String(row.received_at),
});

export class InboxStore {
  constructor(
    private db: Db,
    private clock: Clock,
    private thread: ThreadStore,
  ) {}

  /** Adds an item once per dedupe key. A repeat delivery is ignored. */
  add(input: Omit<InboxItem, "id" | "receivedAt">): { added: boolean; id: string } {
    return this.db.tx(() => {
      const out = this.insert(input);
      if (out.added && input.kind === "user_message") this.thread.add(input.ownerId, "person", out.id);
      return out;
    });
  }

  private insert(input: Omit<InboxItem, "id" | "receivedAt">): { added: boolean; id: string } {
    const id = newId("in");
    const { changes } = this.db.run(
      `INSERT OR IGNORE INTO inbox (id, owner_id, task_id, kind, body, dedupe_key, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      id,
      input.ownerId,
      input.taskId,
      input.kind,
      json(input.body),
      input.dedupeKey,
      iso(this.clock),
    );
    if (changes === 1) return { added: true, id };
    const existing = this.db.get("SELECT id FROM inbox WHERE dedupe_key = ?", input.dedupeKey);
    return { added: false, id: String(existing?.id) };
  }

  /** Who has something waiting: a task, or a person whose message no task has taken yet. */
  pendingKeys(): string[] {
    return this.db
      .all(
        `SELECT CASE WHEN task_id IS NULL THEN 'owner:' || owner_id ELSE 'task:' || task_id END AS k,
                MIN(received_at) AS first
         FROM inbox WHERE consumed_at IS NULL GROUP BY k ORDER BY first`,
      )
      .map((row) => String(row.k));
  }

  forTask(taskId: string): InboxItem[] {
    return this.db
      .all("SELECT * FROM inbox WHERE task_id = ? AND consumed_at IS NULL ORDER BY received_at, id", taskId)
      .map(inboxOf);
  }

  untaken(ownerId: string): InboxItem[] {
    return this.db
      .all(
        "SELECT * FROM inbox WHERE owner_id = ? AND task_id IS NULL AND consumed_at IS NULL ORDER BY received_at, id",
        ownerId,
      )
      .map(inboxOf);
  }

  assign(itemId: string, taskId: string): void {
    this.db.run("UPDATE inbox SET task_id = ? WHERE id = ? AND consumed_at IS NULL", taskId, itemId);
  }

  consume(itemId: string): void {
    this.db.run("UPDATE inbox SET consumed_at = ? WHERE id = ?", iso(this.clock), itemId);
  }
}

// ---------- ledger: actions and approvals ----------

const actionOf = (row: Row): Action => ({
  id: String(row.id),
  taskId: String(row.task_id),
  tool: String(row.tool),
  args: parse<Record<string, unknown>>(row.args),
  argsHash: String(row.args_hash),
  intentKey: String(row.intent_key),
  state: row.state as ActionState,
  result: row.result == null ? null : parse<Record<string, unknown>>(row.result),
  approvalId: row.approval_id == null ? null : String(row.approval_id),
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});

const approvalOf = (row: Row): Approval => ({
  id: String(row.id),
  actionId: String(row.action_id),
  ownerId: String(row.owner_id),
  argsHash: String(row.args_hash),
  summary: String(row.summary),
  expiresAt: String(row.expires_at),
  decision: (row.decision as Approval["decision"]) ?? null,
  consumedAt: row.consumed_at == null ? null : String(row.consumed_at),
});

export class LedgerStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  /** One row per intent key: asking for the same action again returns the first row (decision 0004). */
  propose(input: {
    taskId: string;
    tool: string;
    args: Record<string, unknown>;
    argsHash: string;
    intentKey: string;
    state: "proposed" | "approved";
  }): { action: Action; created: boolean } {
    const now = iso(this.clock);
    const { changes } = this.db.run(
      `INSERT OR IGNORE INTO actions (id, task_id, tool, args, args_hash, intent_key, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId("act"),
      input.taskId,
      input.tool,
      json(input.args),
      input.argsHash,
      input.intentKey,
      input.state,
      now,
      now,
    );
    return { action: this.byIntent(input.intentKey)!, created: changes === 1 };
  }

  byIntent(intentKey: string): Action | undefined {
    const row = this.db.get("SELECT * FROM actions WHERE intent_key = ?", intentKey);
    return row && actionOf(row);
  }

  get(id: string): Action | undefined {
    const row = this.db.get("SELECT * FROM actions WHERE id = ?", id);
    return row && actionOf(row);
  }

  forTask(taskId: string, states?: ActionState[]): Action[] {
    const rows = this.db.all("SELECT * FROM actions WHERE task_id = ? ORDER BY created_at, id", taskId).map(actionOf);
    return states ? rows.filter((a) => states.includes(a.state)) : rows;
  }

  byThread(threadId: string): Action | undefined {
    const row = this.db.get("SELECT * FROM actions WHERE json_extract(result, '$.threadId') = ?", threadId);
    return row && actionOf(row);
  }

  /** Moves an action only from the state the caller saw, so two runners can't both move it. */
  move(action: Action, to: ActionState, result?: Record<string, unknown> | null): boolean {
    const { changes } = this.db.run(
      `UPDATE actions SET state = ?, result = COALESCE(?, result), updated_at = ? WHERE id = ? AND state = ?`,
      to,
      result == null ? null : json(result),
      iso(this.clock),
      action.id,
      action.state,
    );
    return changes === 1;
  }

  /** A failed or expired action may be tried again; it needs a fresh approval. */
  reopen(action: Action, to: "proposed" | "approved"): boolean {
    const { changes } = this.db.run(
      "UPDATE actions SET state = ?, approval_id = NULL, updated_at = ? WHERE id = ? AND state = ?",
      to,
      iso(this.clock),
      action.id,
      action.state,
    );
    return changes === 1;
  }

  requestApproval(action: Action, ownerId: string, summary: string, ttlMs: number): Approval {
    return this.db.tx(() => {
      const current = this.get(action.id)!;
      if (current.approvalId) return this.approval(current.approvalId)!;
      const id = newId("apr");
      this.db.run(
        `INSERT INTO approvals (id, action_id, owner_id, args_hash, summary, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        action.id,
        ownerId,
        action.argsHash,
        summary,
        addMs(this.clock.now(), ttlMs).toISOString(),
      );
      this.db.run("UPDATE actions SET approval_id = ? WHERE id = ?", id, action.id);
      return this.approval(id)!;
    });
  }

  approval(id: string): Approval | undefined {
    const row = this.db.get("SELECT * FROM approvals WHERE id = ?", id);
    return row && approvalOf(row);
  }

  /**
   * Takes back an approval the person hasn't answered, and parks its action, so a later yes to the
   * old request can't use it. Returns false if they answered first.
   */
  withdraw(id: string): boolean {
    return this.db.tx(() => {
      const { changes } = this.db.run("UPDATE approvals SET decision = 'withdrawn', decided_at = ? WHERE id = ? AND decision IS NULL", iso(this.clock), id);
      if (changes === 0) return false;
      this.db.run("UPDATE actions SET state = 'expired', updated_at = ? WHERE approval_id = ? AND state = 'proposed'", iso(this.clock), id);
      return true;
    });
  }

  /** Records the person's answer once, and only before the approval expires. */
  decide(id: string, decision: "approved" | "declined"): boolean {
    const now = iso(this.clock);
    const { changes } = this.db.run(
      "UPDATE approvals SET decision = ?, decided_at = ? WHERE id = ? AND decision IS NULL AND expires_at > ?",
      decision,
      now,
      id,
      now,
    );
    return changes === 1;
  }

  /**
   * Uses an approval: one statement checks the decision, the exact arguments, the expiry and that
   * it was not used before (decision 0005).
   */
  consume(id: string, argsHash: string): boolean {
    const now = iso(this.clock);
    const { changes } = this.db.run(
      `UPDATE approvals SET consumed_at = ?
       WHERE id = ? AND decision = 'approved' AND consumed_at IS NULL AND args_hash = ? AND expires_at > ?`,
      now,
      id,
      argsHash,
      now,
    );
    return changes === 1;
  }
}

// ---------- outbox ----------

export interface OutboxMessage {
  seq: number;
  key: string;
  ownerId: string;
  taskId: string | null;
  text: string;
  createdAt: string;
  sentAt: string | null;
}

const outboxOf = (row: Row): OutboxMessage => ({
  seq: Number(row.seq),
  key: String(row.key),
  ownerId: String(row.owner_id),
  taskId: row.task_id == null ? null : String(row.task_id),
  text: String(row.text),
  createdAt: String(row.created_at),
  sentAt: row.sent_at == null ? null : String(row.sent_at),
});

export class OutboxStore {
  constructor(
    private db: Db,
    private clock: Clock,
    private thread: ThreadStore,
  ) {}

  /** Queues a message to the person once per key, whatever its words. */
  enqueue(input: { key: string; ownerId: string; taskId: string | null; text: string }): boolean {
    return this.db.tx(() => {
      const added = this.insert(input);
      if (added) this.thread.add(input.ownerId, "kid", input.key);
      return added;
    });
  }

  private insert(input: { key: string; ownerId: string; taskId: string | null; text: string }): boolean {
    const { changes } = this.db.run(
      "INSERT OR IGNORE INTO outbox (key, owner_id, task_id, text, created_at) VALUES (?, ?, ?, ?, ?)",
      input.key,
      input.ownerId,
      input.taskId,
      input.text,
      iso(this.clock),
    );
    return changes === 1;
  }

  unsent(): OutboxMessage[] {
    return this.db.all("SELECT * FROM outbox WHERE sent_at IS NULL ORDER BY seq").map(outboxOf);
  }

  forOwner(ownerId: string): OutboxMessage[] {
    return this.db.all("SELECT * FROM outbox WHERE owner_id = ? ORDER BY seq", ownerId).map(outboxOf);
  }

  markSent(key: string): void {
    this.db.run("UPDATE outbox SET sent_at = ? WHERE key = ? AND sent_at IS NULL", iso(this.clock), key);
  }
}

// ---------- timers ----------

export type TimerKind = "give_up" | "reconcile" | "continue";

export class TimerStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  set(input: { key: string; taskId: string; ownerId: string; kind: TimerKind; fireAt: Date }): void {
    this.db.run(
      "INSERT OR IGNORE INTO timers (key, task_id, owner_id, kind, fire_at) VALUES (?, ?, ?, ?, ?)",
      input.key,
      input.taskId,
      input.ownerId,
      input.kind,
      input.fireAt.toISOString(),
    );
  }

  due(): { key: string; taskId: string; ownerId: string; kind: TimerKind }[] {
    return this.db
      .all("SELECT * FROM timers WHERE fired_at IS NULL AND fire_at <= ? ORDER BY fire_at", iso(this.clock))
      .map((row) => ({
        key: String(row.key),
        taskId: String(row.task_id),
        ownerId: String(row.owner_id),
        kind: row.kind as TimerKind,
      }));
  }

  markFired(key: string): void {
    this.db.run("UPDATE timers SET fired_at = ? WHERE key = ?", iso(this.clock), key);
  }
}

// ---------- memory ----------

export class MemoryStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  /**
   * Closes the current fact for this key and opens the new one, in one transaction (decision 0009).
   * `about` is "me" for the person themselves, or the name of someone they told Kid about.
   */
  remember(ownerId: string, about: string, key: string, value: string, sourceTaskId: string | null): void {
    const now = iso(this.clock);
    this.db.tx(() => {
      this.db.run(
        "UPDATE memory SET valid_to = ? WHERE owner_id = ? AND about = ? COLLATE NOCASE AND key = ? AND valid_to IS NULL",
        now,
        ownerId,
        about,
        key,
      );
      this.db.run(
        "INSERT INTO memory (owner_id, about, key, value, valid_from, source_task_id) VALUES (?, ?, ?, ?, ?, ?)",
        ownerId,
        about,
        key,
        value,
        now,
        sourceTaskId,
      );
    });
  }

  /** Closes facts, keeping their history. "*" matches every key, or everyone. Returns how many. */
  forget(ownerId: string, about: string, key: string): number {
    const now = iso(this.clock);
    return this.db.run(
      `UPDATE memory SET valid_to = ? WHERE owner_id = ? AND valid_to IS NULL
         AND (? = '*' OR about = ? COLLATE NOCASE) AND (? = '*' OR key = ?)`,
      now,
      ownerId,
      about,
      about,
      key,
      key,
    ).changes;
  }

  current(ownerId: string, limit: number): MemoryFact[] {
    return this.db
      .all(
        "SELECT about, key, value, valid_from FROM memory WHERE owner_id = ? AND valid_to IS NULL ORDER BY valid_from DESC, id DESC LIMIT ?",
        ownerId,
        limit,
      )
      .map((row) => ({ about: String(row.about), key: String(row.key), value: String(row.value), validFrom: String(row.valid_from) }));
  }

  history(ownerId: string, key: string, about = "me"): { value: string; validFrom: string; validTo: string | null }[] {
    return this.db
      .all("SELECT value, valid_from, valid_to FROM memory WHERE owner_id = ? AND about = ? COLLATE NOCASE AND key = ? ORDER BY id", ownerId, about, key)
      .map((row) => ({
        value: String(row.value),
        validFrom: String(row.valid_from),
        validTo: row.valid_to == null ? null : String(row.valid_to),
      }));
  }
}

// ---------- reminders ----------

export type Repeat = "none" | "daily" | "weekdays" | "weekly";

export class ReminderStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  /** Once per key: a retried call gets the reminder it already made. */
  set(ownerId: string, input: { text: string; fireAt: Date; key: string; taskId: string | null; repeat?: Repeat }) {
    this.db.run(
      "INSERT OR IGNORE INTO reminders (id, key, owner_id, task_id, text, fire_at, repeat) VALUES (?, ?, ?, ?, ?, ?, ?)",
      newId("rem"),
      input.key,
      ownerId,
      input.taskId,
      input.text,
      input.fireAt.toISOString(),
      input.repeat ?? "none",
    );
    return this.find(input.key)!;
  }

  private row = (row: Row) => ({ id: String(row.id), text: String(row.text), fireAt: String(row.fire_at), repeat: String(row.repeat) as Repeat });

  find(key: string) {
    const row = this.db.get("SELECT id, text, fire_at, repeat FROM reminders WHERE key = ?", key);
    return row && this.row(row);
  }

  upcoming(ownerId: string) {
    return this.db.all("SELECT id, text, fire_at, repeat FROM reminders WHERE owner_id = ? AND sent_at IS NULL AND cancelled_at IS NULL ORDER BY fire_at", ownerId).map(this.row);
  }

  cancel(ownerId: string, id: string): boolean {
    return this.db.run("UPDATE reminders SET cancelled_at = ? WHERE id = ? AND owner_id = ? AND sent_at IS NULL AND cancelled_at IS NULL", iso(this.clock), id, ownerId).changes === 1;
  }

  due() {
    return this.db
      .all("SELECT id, owner_id, text, fire_at, repeat FROM reminders WHERE sent_at IS NULL AND cancelled_at IS NULL AND fire_at <= ? ORDER BY fire_at", iso(this.clock))
      .map((row) => ({ ...this.row(row), ownerId: String(row.owner_id) }));
  }

  markSent(id: string): void {
    this.db.run("UPDATE reminders SET sent_at = ? WHERE id = ?", iso(this.clock), id);
  }

  /** A repeating reminder moves on to its next time instead of closing. */
  moveTo(id: string, fireAt: Date): void {
    this.db.run("UPDATE reminders SET fire_at = ? WHERE id = ?", fireAt.toISOString(), id);
  }
}

// ---------- lists ----------

export class ListStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  /** Once per key: a retried add adds nothing more. Items already on the list aren't added twice. */
  add(ownerId: string, list: string, items: string[], key: string): number {
    return this.db.tx(() => {
      if (this.added(key)) return this.added(key);
      const have = new Set(this.show(ownerId, list).map((s) => s.toLowerCase()));
      let n = 0;
      for (const item of items) {
        if (have.has(item.toLowerCase())) continue;
        have.add(item.toLowerCase());
        this.db.run("INSERT INTO list_items (owner_id, list, item, add_key, added_at) VALUES (?, ?, ?, ?, ?)", ownerId, list, item, key, iso(this.clock));
        n++;
      }
      return n;
    });
  }

  added(key: string): number {
    return Number(this.db.get("SELECT COUNT(*) AS n FROM list_items WHERE add_key = ?", key)?.n ?? 0);
  }

  show(ownerId: string, list: string): string[] {
    return this.db.all("SELECT item FROM list_items WHERE owner_id = ? AND list = ? AND removed_at IS NULL ORDER BY id", ownerId, list).map((r) => String(r.item));
  }

  names(ownerId: string): { list: string; count: number }[] {
    return this.db
      .all("SELECT list, COUNT(*) AS n FROM list_items WHERE owner_id = ? AND removed_at IS NULL GROUP BY list ORDER BY MAX(id) DESC", ownerId)
      .map((r) => ({ list: String(r.list), count: Number(r.n) }));
  }

  /** Matches items whole, ignoring case, or by a word they contain when only one item has it. */
  remove(ownerId: string, list: string, items: string[]): string[] {
    return this.db.tx(() => {
      const open = this.db.all("SELECT id, item FROM list_items WHERE owner_id = ? AND list = ? AND removed_at IS NULL", ownerId, list).map((r) => ({ id: Number(r.id), item: String(r.item) }));
      const gone = items.includes("*")
        ? open
        : items.flatMap((want) => {
            const w = want.trim().toLowerCase();
            const exact = open.filter((o) => o.item.toLowerCase() === w);
            const partial = open.filter((o) => o.item.toLowerCase().includes(w));
            return exact.length ? exact : partial.length === 1 ? partial : [];
          });
      for (const g of gone) this.db.run("UPDATE list_items SET removed_at = ? WHERE id = ?", iso(this.clock), g.id);
      return [...new Set(gone.map((g) => g.item))];
    });
  }
}

// ---------- care ----------

/** Whether a person is in care after a crisis message, and since when (decision 0020). */
export class CareStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  start(ownerId: string, kind: "self" | "other"): void {
    this.db.run(
      "INSERT INTO care (owner_id, kind, since) VALUES (?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET kind = excluded.kind, since = excluded.since",
      ownerId,
      kind,
      iso(this.clock),
    );
  }

  /** The care the person is in, if it began less than `windowMs` ago. */
  active(ownerId: string, windowMs: number): { kind: "self" | "other"; since: string } | undefined {
    const row = this.db.get("SELECT kind, since FROM care WHERE owner_id = ?", ownerId);
    if (!row || this.clock.now().getTime() - Date.parse(String(row.since)) > windowMs) return undefined;
    return { kind: String(row.kind) as "self" | "other", since: String(row.since) };
  }

  end(ownerId: string): void {
    this.db.run("DELETE FROM care WHERE owner_id = ?", ownerId);
  }
}

// ---------- leases ----------

export class LeaseStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  /** Takes the lease if it is free or has run out. One turn per task at a time (decision 0006). */
  acquire(key: string, holder: string, ttlMs: number): boolean {
    const now = this.clock.now();
    const { changes } = this.db.run(
      `INSERT INTO leases (key, holder, until) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET holder = excluded.holder, until = excluded.until WHERE leases.until <= ?`,
      key,
      holder,
      addMs(now, ttlMs).toISOString(),
      now.toISOString(),
    );
    return changes === 1;
  }

  held(key: string): boolean {
    const row = this.db.get("SELECT until FROM leases WHERE key = ?", key);
    return row !== undefined && String(row.until) > this.clock.now().toISOString();
  }

  release(key: string, holder: string): void {
    this.db.run("DELETE FROM leases WHERE key = ? AND holder = ?", key, holder);
  }
}

export interface Stores {
  db: Db;
  clock: Clock;
  tasks: TaskStore;
  conversation: ConversationStore;
  thread: ThreadStore;
  inbox: InboxStore;
  ledger: LedgerStore;
  outbox: OutboxStore;
  timers: TimerStore;
  memory: MemoryStore;
  care: CareStore;
  reminders: ReminderStore;
  lists: ListStore;
  leases: LeaseStore;
}

export function storesOf(db: Db, clock: Clock): Stores {
  const thread = new ThreadStore(db, clock);
  return {
    db,
    clock,
    tasks: new TaskStore(db, clock),
    conversation: new ConversationStore(db, clock),
    thread,
    inbox: new InboxStore(db, clock, thread),
    ledger: new LedgerStore(db, clock),
    outbox: new OutboxStore(db, clock, thread),
    timers: new TimerStore(db, clock),
    memory: new MemoryStore(db, clock),
    care: new CareStore(db, clock),
    reminders: new ReminderStore(db, clock),
    lists: new ListStore(db, clock),
    leases: new LeaseStore(db, clock),
  };
}
