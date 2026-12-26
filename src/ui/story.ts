import type { Harness } from "../harness";
import { parse } from "../store/db";
import { ATTR, type SavedSpan } from "../trace/tracer";

/**
 * What happened, in order, in plain terms: messages in and out, each model call with what it
 * decided, and each tool run with what it returned. Built from what the harness already keeps:
 * the inbox, the outbox, spans, and each task's conversation with the model.
 */
export type StoryItem =
  | { kind: "person"; at: string; text: string }
  | { kind: "approval"; at: string; decision: string }
  | { kind: "outside"; at: string; text: string }
  | { kind: "kid"; at: string; text: string; approvalId?: string }
  | { kind: "turn"; at: string; woke: "message" | "task"; outcome?: string }
  | { kind: "guard"; at: string; guard: string }
  | { kind: "memory"; at: string; kept: string[]; refused: string[]; forgot: string[] }
  | {
      kind: "model";
      at: string;
      purpose: "triage" | "agent" | "care" | "summary";
      model: string;
      running: boolean;
      ms?: number;
      tokensIn?: number;
      cachedIn?: number;
      tokensOut?: number;
      costUsd?: number;
      stop?: string;
      fellBackFrom?: string[];
      triage?: { decision: string; taskTitle?: string };
      said?: string;
      thought?: boolean;
      calls?: { name: string; input: unknown }[];
      error?: string;
    }
  | { kind: "tool"; at: string; name: string; running: boolean; ms?: number; input?: unknown; result?: string; isError?: boolean; state?: string; approved?: boolean; error?: string }
  | { kind: "check"; at: string; name: string; found?: boolean; running: boolean };

type Block = Record<string, unknown>;
const ORDER: Record<StoryItem["kind"], number> = { person: 0, approval: 0, outside: 0, turn: 1, guard: 2, memory: 2, model: 2, tool: 2, check: 2, kid: 3 };
const ms = (s: { startedAt: string; endedAt?: string }) => (s.endedAt ? Date.parse(s.endedAt) - Date.parse(s.startedAt) : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);

export function buildStory(harness: Harness, ownerId: string | undefined, turnIds: string[]): StoryItem[] {
  const { db } = harness.stores;
  const where = ownerId ? "WHERE owner_id = ?" : "";
  const args = ownerId ? [ownerId] : [];
  const items: StoryItem[] = [];

  for (const r of db.all(`SELECT kind, body, received_at AS at FROM inbox ${where}`, ...args)) {
    const body = parse<Block>(r.body);
    const at = String(r.at);
    if (r.kind === "user_message") items.push({ kind: "person", at, text: String(body.text) });
    if (r.kind === "approval_decision") items.push({ kind: "approval", at, decision: String(body.decision) });
    if (r.kind === "external_reply") items.push({ kind: "outside", at, text: String(body.text) });
  }
  for (const r of db.all(`SELECT key, text, created_at AS at FROM outbox ${where}`, ...args)) {
    const key = String(r.key);
    items.push({ kind: "kid", at: String(r.at), text: String(r.text), ...(key.startsWith("approval:") ? { approvalId: key.slice(9) } : {}) });
  }

  // Every model message and tool result, by task, so each span can show what it carried.
  const spans: (SavedSpan & { running?: boolean })[] = turnIds.flatMap((id) => harness.tracer.forTurn(id));
  const live = harness.tracer.running().filter((s) => !ownerId || turnIds.includes(s.turnId));
  spans.push(...live.map((s) => ({ ...s, status: "running", endedAt: "", running: true })));
  // Turns arrive newest first; matching calls to messages needs them in the order they ran.
  spans.sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const taskOf = new Map<string, string>();
  for (const s of spans) if (s.name.startsWith("invoke_agent") && s.attrs[ATTR.taskId]) taskOf.set(s.spanId, String(s.attrs[ATTR.taskId]));
  const taskIds = new Set(spans.flatMap((s) => (s.attrs[ATTR.taskId] ? [String(s.attrs[ATTR.taskId])] : [])));
  const replies = new Map<string, Block[]>(); // task -> assistant messages' content, in order
  const uses = new Map<string, Block>(); // tool call id -> tool_use block
  const results = new Map<string, Block>(); // tool call id -> tool_result block
  for (const taskId of taskIds) {
    const said: Block[] = [];
    for (const m of harness.stores.conversation.allMessages(taskId)) {
      if (typeof m.content === "string") continue;
      const blocks = m.content as unknown as Block[];
      if (m.role === "assistant") said.push({ blocks });
      for (const b of blocks) {
        if (b.type === "tool_use") uses.set(String(b.id), b);
        if (b.type === "tool_result") results.set(String(b.tool_use_id), b);
      }
    }
    replies.set(taskId, said);
  }
  const titles = new Map(db.all("SELECT id, title FROM tasks").map((r) => [String(r.id), String(r.title)]));

  // The k-th finished agent call of a task wrote its k-th assistant message. Counted from the
  // end, so a task with older turns than the view reads still lines up.
  const agentCalls = new Map<string, SavedSpan[]>();
  for (const s of spans) {
    if (s.name.startsWith("chat ") && s.name !== "chat triage" && s.name !== "chat summary" && s.status === "ok") {
      const id = String(s.attrs[ATTR.taskId]);
      agentCalls.set(id, [...(agentCalls.get(id) ?? []), s]);
    }
  }
  const replyOf = new Map<string, Block>();
  for (const [taskId, calls] of agentCalls) {
    const said = replies.get(taskId) ?? [];
    calls.forEach((s, i) => {
      const reply = said[said.length - calls.length + i];
      if (reply) replyOf.set(s.spanId, reply);
    });
  }

  for (const s of spans) {
    const at = s.startedAt;
    const running = Boolean(s.running);
    const error = s.attrs["error.message"] ? String(s.attrs["error.message"]) : undefined;
    if (s.name.startsWith("invoke_agent")) {
      const key = String(s.attrs["harness.turn.key"] ?? "");
      items.push({ kind: "turn", at, woke: key.startsWith("task:") ? "task" : "message", ...(s.attrs[ATTR.outcome] ? { outcome: String(s.attrs[ATTR.outcome]) } : {}) });
    } else if (s.name === "remember") {
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      items.push({ kind: "memory", at, kept: list(s.attrs["harness.memory.kept"]), refused: list(s.attrs["harness.memory.refused"]), forgot: list(s.attrs["harness.memory.forgot"]) });
    } else if (s.name.startsWith("guard ")) {
      items.push({ kind: "guard", at, guard: s.name.slice(6) });
    } else if (s.name.startsWith("chat ")) {
      const purpose = s.name === "chat triage" ? "triage" : s.name === "chat care" ? "care" : s.name === "chat summary" ? "summary" : "agent";
      const reply = replyOf.get(s.spanId)?.blocks as Block[] | undefined;
      const root = spans.find((r) => r.name.startsWith("invoke_agent") && (r.spanId === s.parentId || spans.some((p) => p.spanId === s.parentId && p.parentId === r.spanId)));
      const decision = s.attrs[ATTR.triageDecision];
      items.push({
        kind: "model",
        at,
        purpose,
        model: String(s.attrs[ATTR.responseModel] ?? s.attrs[ATTR.model] ?? ""),
        ...(Array.isArray(s.attrs[ATTR.fellBackFrom]) ? { fellBackFrom: s.attrs[ATTR.fellBackFrom] as string[] } : {}),
        running,
        ms: ms(s),
        tokensIn: num(s.attrs[ATTR.inputTokens]),
        cachedIn: num(s.attrs[ATTR.cacheReadTokens]),
        tokensOut: num(s.attrs[ATTR.outputTokens]),
        costUsd: num(s.attrs[ATTR.costUsd]),
        stop: Array.isArray(s.attrs[ATTR.finishReason]) ? String((s.attrs[ATTR.finishReason] as unknown[])[0]) : undefined,
        ...(decision ? { triage: { decision: String(decision), taskTitle: root ? titles.get(taskOf.get(root.spanId) ?? "") : undefined } } : {}),
        ...(reply
          ? {
              said: reply.filter((b) => b.type === "text").map((b) => String(b.text)).join("\n") || undefined,
              thought: reply.some((b) => b.type === "thinking" || b.type === "redacted_thinking"),
              calls: reply.filter((b) => b.type === "tool_use").map((b) => ({ name: String(b.name), input: b.input })),
            }
          : {}),
        ...(error ? { error } : {}),
      });
    } else if (s.name.startsWith("execute_tool ")) {
      const callId = s.attrs[ATTR.toolCallId] ? String(s.attrs[ATTR.toolCallId]) : undefined;
      const result = callId ? results.get(callId) : undefined;
      const content = result?.content;
      const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => String((c as Block).text ?? "")).join("\n") : undefined;
      items.push({
        kind: "tool",
        at,
        name: String(s.attrs[ATTR.toolName]),
        running,
        ms: ms(s),
        ...(callId && uses.get(callId) ? { input: uses.get(callId)!.input } : {}),
        ...(text != null ? { result: text.slice(0, 800), isError: result?.is_error === true } : {}),
        ...(s.attrs[ATTR.actionState] ? { state: String(s.attrs[ATTR.actionState]) } : {}),
        ...(s.attrs["harness.approved"] ? { approved: true } : {}),
        ...(error ? { error } : {}),
      });
    } else if (s.name.startsWith("check_tool ")) {
      const found = s.attrs["harness.check.found"];
      items.push({ kind: "check", at, name: String(s.attrs[ATTR.toolName]), running, ...(typeof found === "boolean" ? { found } : {}) });
    }
  }

  return items.sort((a, b) => a.at.localeCompare(b.at) || ORDER[a.kind] - ORDER[b.kind]);
}
