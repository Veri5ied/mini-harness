import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  checks TEXT NOT NULL,
  facts TEXT NOT NULL,
  wait TEXT,
  send_backs INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_owner_state ON tasks(owner_id, state);

-- Append-only: rows are never updated or deleted (decision 0008).
CREATE TABLE IF NOT EXISTS conversation (
  task_id TEXT NOT NULL REFERENCES tasks(id),
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (task_id, seq)
);

CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  task_id TEXT,
  kind TEXT NOT NULL,
  body TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  received_at TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS inbox_pending ON inbox(consumed_at, received_at);

CREATE TABLE IF NOT EXISTS actions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  intent_key TEXT NOT NULL UNIQUE,
  state TEXT NOT NULL,
  result TEXT,
  approval_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS actions_task ON actions(task_id, state);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  action_id TEXT NOT NULL REFERENCES actions(id),
  owner_id TEXT NOT NULL,
  args_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decision TEXT,
  decided_at TEXT,
  consumed_at TEXT
);

CREATE TABLE IF NOT EXISTS outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  task_id TEXT,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS timers (
  key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  owner_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  fire_at TEXT NOT NULL,
  fired_at TEXT
);
CREATE INDEX IF NOT EXISTS timers_due ON timers(fired_at, fire_at);

CREATE TABLE IF NOT EXISTS memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  about TEXT NOT NULL DEFAULT 'me',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  source_task_id TEXT
);

-- Reminders the harness sends itself at their time, with no model call (decision 0022).
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  task_id TEXT,
  text TEXT NOT NULL,
  fire_at TEXT NOT NULL,
  repeat TEXT NOT NULL DEFAULT 'none',
  sent_at TEXT,
  cancelled_at TEXT
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(sent_at, cancelled_at, fire_at);

-- Lists and notes the person keeps (decision 0023). An item is closed, never deleted.
CREATE TABLE IF NOT EXISTS list_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id TEXT NOT NULL,
  list TEXT NOT NULL,
  item TEXT NOT NULL,
  add_key TEXT NOT NULL,
  added_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX IF NOT EXISTS list_items_open ON list_items(owner_id, list, removed_at);
CREATE INDEX IF NOT EXISTS list_items_key ON list_items(add_key);

-- A crisis message puts the person in care for a while (decision 0020). Nothing they said is kept.
CREATE TABLE IF NOT EXISTS care (
  owner_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  since TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS leases (
  key TEXT PRIMARY KEY,
  holder TEXT NOT NULL,
  until TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS spans (
  span_id TEXT PRIMARY KEY,
  turn_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  attrs TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS spans_turn ON spans(turn_id);
`;

/** Brings a database made by an earlier version up to this one. Each step runs once. */
function migrate(sql: DatabaseSync): void {
  const columns = sql.prepare("PRAGMA table_info(memory)").all().map((c) => String((c as Row).name));
  if (!columns.includes("about")) sql.exec("ALTER TABLE memory ADD COLUMN about TEXT NOT NULL DEFAULT 'me'");
  const reminderColumns = sql.prepare("PRAGMA table_info(reminders)").all().map((c) => String((c as Row).name));
  if (!reminderColumns.includes("repeat")) sql.exec("ALTER TABLE reminders ADD COLUMN repeat TEXT NOT NULL DEFAULT 'none'");
  sql.exec(`DROP INDEX IF EXISTS memory_current;
CREATE UNIQUE INDEX IF NOT EXISTS memory_current_about ON memory(owner_id, about COLLATE NOCASE, key) WHERE valid_to IS NULL;`);
}

export type Row = Record<string, unknown>;

export class Db {
  readonly sql: DatabaseSync;
  private depth = 0;

  constructor(path: string) {
    this.sql = new DatabaseSync(path);
    this.sql.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.sql.exec(SCHEMA);
    migrate(this.sql);
  }

  /** Runs `fn` in one transaction. Nested calls join the outer one. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.sql.exec("BEGIN IMMEDIATE");
    this.depth++;
    try {
      const out = fn();
      this.sql.exec("COMMIT");
      return out;
    } catch (error) {
      this.sql.exec("ROLLBACK");
      throw error;
    } finally {
      this.depth--;
    }
  }

  run(query: string, ...params: unknown[]): { changes: number } {
    const out = this.sql.prepare(query).run(...(params as never[]));
    return { changes: Number(out.changes) };
  }

  get(query: string, ...params: unknown[]): Row | undefined {
    return this.sql.prepare(query).get(...(params as never[])) as Row | undefined;
  }

  all(query: string, ...params: unknown[]): Row[] {
    return this.sql.prepare(query).all(...(params as never[])) as Row[];
  }

  close(): void {
    this.sql.close();
  }
}

export const json = (value: unknown): string => JSON.stringify(value);
export const parse = <T>(text: unknown): T => JSON.parse(String(text)) as T;
