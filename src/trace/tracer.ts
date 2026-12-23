import { AsyncLocalStorage } from "node:async_hooks";
import type { Db } from "../store/db";
import { json, parse } from "../store/db";
import { type Clock, newId } from "../core/util";

/**
 * Attribute names in one place. `gen_ai.*` follow the OpenTelemetry GenAI conventions (still in
 * Development status); `harness.*` are ours. Message text never goes in a span (decision 0012).
 */
export const ATTR = {
  operation: "gen_ai.operation.name",
  model: "gen_ai.request.model",
  inputTokens: "gen_ai.usage.input_tokens",
  outputTokens: "gen_ai.usage.output_tokens",
  cacheReadTokens: "gen_ai.usage.cache_read.input_tokens",
  cacheWriteTokens: "gen_ai.usage.cache_creation.input_tokens",
  finishReason: "gen_ai.response.finish_reasons",
  toolName: "gen_ai.tool.name",
  toolCallId: "gen_ai.tool.call.id",
  taskId: "harness.task.id",
  step: "harness.loop_step",
  outcome: "harness.outcome",
  intentKey: "harness.action.intent_key",
  actionState: "harness.action.state",
  approvalId: "harness.approval.id",
  costUsd: "harness.cost_usd",
  responseModel: "gen_ai.response.model",
  fellBackFrom: "harness.model.fell_back_from",
  toolCalls: "harness.tool_calls",
  triageDecision: "harness.triage.decision",
} as const;

export interface Span {
  id: string;
  set(attrs: Record<string, unknown>): void;
}

export interface SavedSpan {
  spanId: string;
  parentId: string | null;
  name: string;
  attrs: Record<string, unknown>;
  status: string;
  startedAt: string;
  endedAt: string;
}

export class Tracer {
  private current = new AsyncLocalStorage<string>();

  /** Spans still running, for the visualizer. Saved spans are only written when they end. */
  private open = new Map<string, { spanId: string; turnId: string; parentId: string | null; name: string; attrs: Record<string, unknown>; startedAt: string }>();

  constructor(
    private db: Db,
    private clock: Clock,
  ) {}

  running() {
    return [...this.open.values()];
  }

  async span<T>(turnId: string, name: string, attrs: Record<string, unknown>, fn: (span: Span) => Promise<T>): Promise<T> {
    const id = newId("span");
    const parentId = this.current.getStore() ?? null;
    const all = { ...attrs };
    const startedAt = this.clock.now().toISOString();
    const span: Span = { id, set: (more) => Object.assign(all, more) };
    this.open.set(id, { spanId: id, turnId, parentId, name, attrs: all, startedAt });
    let status = "ok";
    try {
      return await this.current.run(id, () => fn(span));
    } catch (error) {
      status = "error";
      all["error.type"] = error instanceof Error ? error.name : "unknown";
      // The error's own words (a provider's "insufficient credits", a timeout), never message text.
      all["error.message"] = (error instanceof Error ? error.message : String(error)).slice(0, 300);
      throw error;
    } finally {
      this.open.delete(id);
      this.db.run(
        "INSERT INTO spans (span_id, turn_id, parent_id, name, attrs, status, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        id,
        turnId,
        parentId,
        name,
        json(all),
        status,
        startedAt,
        this.clock.now().toISOString(),
      );
    }
  }

  forTurn(turnId: string): SavedSpan[] {
    return this.db.all("SELECT * FROM spans WHERE turn_id = ? ORDER BY started_at, ended_at DESC, rowid", turnId).map((row) => ({
      spanId: String(row.span_id),
      parentId: row.parent_id == null ? null : String(row.parent_id),
      name: String(row.name),
      attrs: parse<Record<string, unknown>>(row.attrs),
      status: String(row.status),
      startedAt: String(row.started_at),
      endedAt: String(row.ended_at),
    }));
  }
}
