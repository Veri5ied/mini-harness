import type { Clock } from "../core/util";
import { crisisKind } from "../safety/crisis";
import type { Db, Row } from "./db";

/** One message of the chat between the person and Kid, whichever task it belonged to. */
export interface ThreadMessage {
  seq: number;
  /** The inbox item's id, or the outbox message's key. */
  key: string;
  who: "person" | "kid";
  text: string;
  taskId: string | null;
  at: string;
}

const messageOf = (row: Row): ThreadMessage => ({
  seq: Number(row.seq),
  key: String(row.key),
  who: row.who as ThreadMessage["who"],
  text: String(row.text ?? ""),
  taskId: row.task_id == null ? null : String(row.task_id),
  at: String(row.at),
});

const SELECT = `SELECT t.seq, t.key, t.who, t.at, COALESCE(i.task_id, o.task_id) AS task_id,
    COALESCE(json_extract(i.body, '$.text'), o.text) AS text
  FROM thread t
  LEFT JOIN inbox i ON t.who = 'person' AND i.id = t.key
  LEFT JOIN outbox o ON t.who = 'kid' AND o.key = t.key
  WHERE t.owner_id = ? AND t.hidden = 0`;
/** A message still waiting for its turn is not part of the earlier chat yet. */
const HANDLED = "AND (t.who = 'kid' OR i.consumed_at IS NOT NULL)";

/**
 * The order of the whole chat (decision 0029). It holds no text of its own: the words stay in the
 * inbox and the outbox, and a hidden message (a crisis, something the person asked Kid to forget)
 * is never shown to a model again.
 */
export class ThreadStore {
  constructor(
    private db: Db,
    private clock: Clock,
  ) {
    this.backfill();
  }

  add(ownerId: string, who: ThreadMessage["who"], key: string): void {
    this.db.run("INSERT OR IGNORE INTO thread (key, owner_id, who, at) VALUES (?, ?, ?, ?)", key, ownerId, who, this.clock.now().toISOString());
  }

  /** Every handled, visible message after `seq`, oldest first. */
  after(ownerId: string, seq: number): ThreadMessage[] {
    return this.db.all(`${SELECT} ${HANDLED} AND t.seq > ? ORDER BY t.seq`, ownerId, seq).map(messageOf);
  }

  /** What the person themselves wrote lately, oldest first. */
  fromPerson(ownerId: string, limit: number): string[] {
    return this.db.all(`${SELECT} ${HANDLED} AND t.who = 'person' ORDER BY t.seq DESC LIMIT ?`, ownerId, limit).map((r) => String(r.text)).reverse();
  }

  seqOf(key: string): number {
    return Number(this.db.get("SELECT seq FROM thread WHERE key = ?", key)?.seq ?? 0);
  }

  /** The best matches and what came right after each, oldest first. */
  search(ownerId: string, words: string, notTask = ""): ThreadMessage[] {
    const terms = [...new Set(words.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2))].slice(0, 8);
    const elsewhere = "AND COALESCE(i.task_id, o.task_id, '') <> ?";
    if (!terms.length) return this.db.all(`${SELECT} ${HANDLED} ${elsewhere} ORDER BY t.seq DESC LIMIT 10`, ownerId, notTask).map(messageOf).reverse();
    const matches = terms.map(() => "instr(lower(COALESCE(json_extract(i.body, '$.text'), o.text)), ?) > 0").join(" OR ");
    const rows = this.db.all(`${SELECT} ${HANDLED} ${elsewhere} AND (${matches}) ORDER BY t.seq DESC LIMIT 200`, ownerId, notTask, ...terms).map(messageOf);
    const score = (m: ThreadMessage) => terms.filter((w) => m.text.toLowerCase().includes(w)).length;
    const best = rows.sort((a, b) => score(b) - score(a) || b.seq - a.seq).slice(0, 6);
    const out = new Map(best.map((m) => [m.seq, m]));
    for (const m of best) {
      const next = this.db.get(`${SELECT} ${HANDLED} ${elsewhere} AND t.seq > ? ORDER BY t.seq LIMIT 1`, ownerId, notTask, m.seq);
      if (next) out.set(Number(next.seq), messageOf(next));
    }
    return [...out.values()].sort((a, b) => a.seq - b.seq);
  }

  hide(...keys: string[]): void {
    for (const key of keys) this.db.run("UPDATE thread SET hidden = 1 WHERE key = ?", key);
  }

  /** Forgetting reaches the chat too: messages naming any of these go, and so does the summary. */
  forget(ownerId: string, terms: string[] | "everything"): void {
    this.db.tx(() => {
      if (terms === "everything") this.db.run("UPDATE thread SET hidden = 1 WHERE owner_id = ?", ownerId);
      else {
        const lower = terms.map((t) => t.trim().toLowerCase()).filter((t) => t.length > 2);
        for (const m of this.db.all(SELECT, ownerId).map(messageOf)) if (lower.some((t) => m.text.toLowerCase().includes(t))) this.hide(m.key);
      }
      this.db.run("DELETE FROM thread_summary WHERE owner_id = ?", ownerId);
    });
  }

  summary(ownerId: string): { text: string; upto: number } | undefined {
    const row = this.db.get("SELECT text, upto FROM thread_summary WHERE owner_id = ?", ownerId);
    return row && { text: String(row.text), upto: Number(row.upto) };
  }

  saveSummary(ownerId: string, text: string, upto: number): void {
    this.db.run(
      "INSERT INTO thread_summary (owner_id, text, upto, at) VALUES (?, ?, ?, ?) ON CONFLICT(owner_id) DO UPDATE SET text = excluded.text, upto = excluded.upto, at = excluded.at",
      ownerId,
      text,
      upto,
      this.clock.now().toISOString(),
    );
  }

  /** A database from before the thread existed gets its chat put in order, once, without crisis messages. */
  private backfill(): void {
    if (this.db.get("SELECT 1 AS n FROM thread LIMIT 1")) return;
    const rows = this.db.all(
      `SELECT id AS key, owner_id, 'person' AS who, received_at AS at, json_extract(body, '$.text') AS text, 0 AS side FROM inbox WHERE kind = 'user_message'
       UNION ALL SELECT key, owner_id, 'kid', created_at, '', 1 FROM outbox ORDER BY at, side`,
    );
    this.db.tx(() => {
      for (const r of rows) this.db.run("INSERT OR IGNORE INTO thread (key, owner_id, who, at) VALUES (?, ?, ?, ?)", r.key, r.owner_id, r.who, r.at);
      for (const r of rows) if (r.who === "person" && crisisKind(String(r.text ?? ""))) this.hide(String(r.key), `reply:${r.key}`);
    });
  }
}
