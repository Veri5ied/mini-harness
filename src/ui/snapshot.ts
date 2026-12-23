import type { Harness } from "../harness";
import { parse } from "../store/db";
import { buildStory } from "./story";

/** Everything the visualizer draws, read in one go. Operators only: it shows every owner's data. */
export function snapshot(harness: Harness, ownerId?: string) {
  const { db } = harness.stores;
  const owner = ownerId ? "WHERE owner_id = ?" : "";
  const args = ownerId ? [ownerId] : [];

  const chat = [
    ...db.all(`SELECT kind, body, received_at AS at FROM inbox ${owner}`, ...args).flatMap((r) => {
      const body = parse<Record<string, unknown>>(r.body);
      if (r.kind === "user_message") return [{ from: "person", text: String(body.text), at: String(r.at) }];
      if (r.kind === "external_reply") return [{ from: "outside", who: String(body.from ?? "them"), text: String(body.text), at: String(r.at) }];
      if (r.kind === "approval_decision") return [{ from: "person", text: body.decision === "approved" ? "✓ Approved" : "✕ Declined", at: String(r.at) }];
      return [];
    }),
    ...db.all(`SELECT key, text, created_at AS at FROM outbox ${owner}`, ...args).map((r) => ({
      from: "kid",
      text: String(r.text),
      at: String(r.at),
      approvalId: String(r.key).startsWith("approval:") ? String(r.key).slice("approval:".length) : undefined,
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const tasks = db.all(`SELECT * FROM tasks ${owner} ORDER BY created_at DESC LIMIT 12`, ...args).map((r) => {
    const facts = parse<Record<string, unknown>>(r.facts);
    const { targets, ...rest } = facts as { targets?: { label: string; kind: string }[] };
    return {
      id: String(r.id),
      title: String(r.title),
      state: String(r.state),
      checks: parse<string[]>(r.checks),
      facts: rest,
      targets: (targets ?? []).map((t) => `${t.label} (${t.kind})`),
      wait: r.wait == null ? null : parse<Record<string, unknown>>(r.wait),
      sendBacks: Number(r.send_backs),
    };
  });
  const taskIds = tasks.map((t) => t.id);
  const inTasks = taskIds.length ? `WHERE task_id IN (${taskIds.map(() => "?").join(",")})` : "WHERE 0";

  const actions = db.all(`SELECT id, task_id, tool, args, state, updated_at FROM actions ${inTasks} ORDER BY created_at DESC`, ...taskIds).map((r) => ({
    id: String(r.id),
    taskId: String(r.task_id),
    tool: String(r.tool),
    args: parse<Record<string, unknown>>(r.args),
    state: String(r.state),
  }));
  const approvals = db
    .all(`SELECT id, summary, expires_at, decision FROM approvals ${owner} ORDER BY rowid DESC LIMIT 20`, ...args)
    .map((r) => ({ id: String(r.id), summary: String(r.summary), expiresAt: String(r.expires_at), decision: r.decision == null ? null : String(r.decision) }));
  const timers = db
    .all(`SELECT key, kind, fire_at, fired_at FROM timers ${inTasks} ORDER BY fire_at`, ...taskIds)
    .map((r) => ({ key: String(r.key), kind: String(r.kind), fireAt: String(r.fire_at), fired: r.fired_at != null }));
  // Reminders are timers the person set: they show beside the harness's own.
  const reminders = db
    .all(`SELECT id, text, fire_at, sent_at FROM reminders ${owner ? `${owner} AND` : "WHERE"} cancelled_at IS NULL ORDER BY fire_at DESC LIMIT 10`, ...args)
    .map((r) => ({ key: String(r.id), kind: "reminder", label: String(r.text), fireAt: String(r.fire_at), fired: r.sent_at != null }));
  timers.push(...reminders.reverse());

  const turnIds = db
    .all(
      ownerId
        ? "SELECT turn_id, MIN(started_at) AS s FROM spans WHERE turn_id IN (SELECT turn_id FROM spans WHERE json_extract(attrs, '$.\"harness.turn.key\"') IN (?, ?) OR json_extract(attrs, '$.\"harness.task.id\"') IN (SELECT id FROM tasks WHERE owner_id = ?)) GROUP BY turn_id ORDER BY s DESC LIMIT 40"
        : "SELECT turn_id, MIN(started_at) AS s FROM spans GROUP BY turn_id ORDER BY s DESC LIMIT 40",
      ...(ownerId ? [`owner:${ownerId}`, `owner:${ownerId}`, ownerId] : []),
    )
    .map((r) => String(r.turn_id));
  const turns = turnIds.slice(0, 6).map((turnId) => ({ turnId, spans: harness.tracer.forTurn(turnId) }));
  const story = buildStory(harness, ownerId, turnIds);

  return {
    now: harness.now().toISOString(),
    model: harness.modelName(),
    story,
    running: harness.tracer.running(),
    chat,
    tasks,
    actions,
    approvals,
    timers,
    turns,
    inboxPending: db.get(`SELECT COUNT(*) AS n FROM inbox WHERE consumed_at IS NULL ${ownerId ? "AND owner_id = ?" : ""}`, ...args)?.n ?? 0,
  };
}
