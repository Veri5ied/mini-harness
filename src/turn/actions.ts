import type Anthropic from "@anthropic-ai/sdk";
import { APPROVAL_TTL_MS, MAX_TOOL_RESULT_CHARS, MAX_SAME_CALL_PER_TURN } from "../core/limits";
import type { Action, Target, Task, Wait } from "../core/types";
import { addMs, hashOf } from "../core/util";
import { DefiniteFailure, type Tool, type ToolContext, type ToolOutcome } from "../tools/tool";
import { ATTR } from "../trace/tracer";
import type { Deps, TurnState } from "./runner";
import { NOTES, WORDS } from "./words";

type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
export type ToolResult = Anthropic.Beta.Messages.BetaToolResultBlockParam;

/** What one tool call left behind, beyond its result for the model. */
export interface UseEffect {
  result: ToolResult;
  approvalId?: string;
  wait?: Wait;
  unknownActionId?: string;
  cannot?: { reason: string; found: string };
}

const clip = (text: string) => (text.length > MAX_TOOL_RESULT_CHARS ? `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut]` : text);
const resultOf = (use: { id: string }, content: string, isError = false): ToolResult => ({
  type: "tool_result",
  tool_use_id: use.id,
  content: clip(content),
  ...(isError ? { is_error: true } : {}),
});

function contextFor(task: Task, deps: Deps, idempotencyKey: string): ToolContext {
  const said = deps.stores.conversation
    .allMessages(task.id)
    .flatMap((m) => (m.role === "user" && typeof m.content === "string" && !m.content.startsWith("[harness]") ? [m.content] : []));
  // A link they sent earlier in the chat is still a link they gave (decisions 0022, 0029).
  const earlier = deps.stores.thread.fromPerson(task.ownerId, 100);
  return { task, clock: deps.clock, services: deps.services, memory: deps.stores.memory, idempotencyKey, timeZone: deps.timeZoneOf(task.ownerId), said: [...earlier, ...said] };
}

/** Facts and targets from a tool go on the task; targets merge by id. */
function apply(taskId: string, outcome: ToolOutcome, deps: Deps): void {
  if (!outcome.facts && !outcome.targets) return;
  const task = deps.stores.tasks.get(taskId)!;
  const facts = { ...task.facts, ...(outcome.facts ?? {}) };
  if (outcome.targets) {
    const merged = new Map(((task.facts.targets as Target[] | undefined) ?? []).map((t) => [t.id, t]));
    for (const target of outcome.targets) merged.set(target.id, target);
    facts.targets = [...merged.values()];
  }
  deps.stores.tasks.update(task, { facts });
}

const waitOf = (outcome: ToolOutcome, deps: Deps, callId: string): Wait | undefined => {
  const w = outcome.wait;
  if (!w) return undefined;
  const giveUpAt = addMs(deps.clock.now(), w.giveUpAfterMs).toISOString();
  return w.kind === "person"
    ? { kind: "person", for: w.for, question: w.question, askId: callId, giveUpAt }
    : { kind: "external_reply", for: w.for, subscription: w.subscription, giveUpAt };
};

/** Runs one tool call the model made (decisions 0004, 0005, 0010). */
export async function runUse(use: ToolUse, state: TurnState, deps: Deps): Promise<UseEffect> {
  return deps.tracer.span(state.turnId, `execute_tool ${use.name}`, { [ATTR.operation]: "execute_tool", [ATTR.toolName]: use.name, [ATTR.toolCallId]: use.id }, async (span) => {
    const task = deps.stores.tasks.get(state.taskId!)!;
    const tool = deps.tools.get(use.name);
    // Name the real tools, so a model that guessed a name can correct itself.
    if (!tool) return { result: resultOf(use, `There is no tool called ${use.name}. The tools are: ${deps.tools.specs().map((s) => s.name).join(", ")}.`, true) };

    const callKey = hashOf({ tool: use.name, input: use.input });
    state.calls ??= new Map();
    const times = (state.calls.get(callKey) ?? 0) + 1;
    state.calls.set(callKey, times);
    if (times > MAX_SAME_CALL_PER_TURN) {
      span.set({ "harness.loop_refused": true });
      return { result: resultOf(use, `You already called ${use.name} with exactly this input ${times - 1} times this turn. Use those results, change the input, or finish.`, true) };
    }

    const parsed = tool.input.safeParse(use.input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      return { result: resultOf(use, `Invalid input: ${issues}`, true) };
    }
    const refused = tool.guard?.(parsed.data, task);
    if (refused) return { result: resultOf(use, refused, true) };

    if (tool.kind === "read") {
      try {
        const outcome = await tool.run(parsed.data, contextFor(task, deps, use.id));
        apply(task.id, outcome, deps);
        const wait = outcome.isError ? undefined : waitOf(outcome, deps, use.id);
        return { result: resultOf(use, outcome.content, outcome.isError), ...(wait ? { wait } : {}), ...(outcome.cannot ? { cannot: outcome.cannot } : {}) };
      } catch (error) {
        return { result: resultOf(use, `The tool failed: ${(error as Error).message}`, true) };
      }
    }

    const intentKey = hashOf({ task: task.id, tool: tool.name, args: parsed.data });
    span.set({ [ATTR.intentKey]: intentKey });
    if (tool.onePerTask) {
      const refused = oneOnly(tool, intentKey, task, state, deps);
      if (refused) {
        span.set({ "harness.one_per_task_refused": true });
        return { result: resultOf(use, refused, true) };
      }
    }
    let { action, created } = deps.stores.ledger.propose({
      taskId: task.id,
      tool: tool.name,
      args: parsed.data as Record<string, unknown>,
      argsHash: hashOf(parsed.data),
      intentKey,
      state: tool.approval === "always" ? "proposed" : "approved",
    });

    if (!created && (action.state === "failed" || action.state === "expired")) {
      deps.stores.ledger.reopen(action, tool.approval === "always" ? "proposed" : "approved");
      action = deps.stores.ledger.get(action.id)!;
    }
    span.set({ [ATTR.actionState]: action.state });

    switch (action.state) {
      case "confirmed":
        return { result: resultOf(use, `Already done earlier. ${String(action.result?.content ?? "")}`) };
      case "rejected":
        return { result: resultOf(use, "The person declined this earlier. Do not try it again unless they ask.", true) };
      case "submitted":
      case "unknown":
        return {
          result: resultOf(use, "Kid is still checking whether this went through. Do not retry it.", true),
          unknownActionId: action.id,
        };
      case "proposed": {
        const summary = tool.describe?.(parsed.data, task) ?? `use ${tool.name}`;
        const approval = deps.stores.ledger.requestApproval(action, task.ownerId, summary, APPROVAL_TTL_MS);
        span.set({ [ATTR.approvalId]: approval.id });
        return {
          result: resultOf(use, `Asked the person to approve: ${summary}. Stop here; their answer arrives later.`),
          approvalId: approval.id,
        };
      }
      case "approved": {
        const ran = await execute(action, tool, parsed.data, task, deps);
        return { result: resultOf(use, ran.content, ran.isError), ...ran.effect };
      }
      default:
        return { result: resultOf(use, "This could not be retried just now. Try again in a moment.", true) };
    }
  });
}

/**
 * Runs an action the ledger allows: approved -> submitted -> confirmed, failed or unknown.
 * A call that fails without an answer is unknown, never failed (decision 0004).
 */
export async function execute(
  action: Action,
  tool: Tool,
  input: unknown,
  task: Task,
  deps: Deps,
): Promise<{ content: string; isError: boolean; effect: Omit<UseEffect, "result"> }> {
  const { ledger } = deps.stores;
  if (!ledger.move(action, "submitted")) {
    return { content: "This is already being done.", isError: true, effect: { unknownActionId: action.id } };
  }
  const submitted: Action = { ...action, state: "submitted" };
  let outcome: ToolOutcome;
  try {
    outcome = await tool.run(input, contextFor(task, deps, action.intentKey));
  } catch (error) {
    if (error instanceof DefiniteFailure) {
      ledger.move(submitted, "failed", { content: error.message });
      return { content: `It didn't happen: ${error.message}`, isError: true, effect: {} };
    }
    ledger.move(submitted, "unknown");
    return {
      content: "The call ended without an answer, so it may or may not have happened. Kid will check before anything else. Do not retry it.",
      isError: true,
      effect: { unknownActionId: action.id },
    };
  }
  ledger.move(submitted, outcome.isError ? "failed" : "confirmed", { ...outcome.result, content: outcome.content });
  if (!outcome.isError) apply(task.id, outcome, deps);
  const wait = outcome.isError ? undefined : waitOf(outcome, deps, action.intentKey);
  return { content: outcome.content, isError: outcome.isError ?? false, effect: wait ? { wait } : {} };
}

/**
 * Before the model runs: check every action whose outcome is unknown, and run every action the
 * person approved since the last turn. Their results are told to the person first (decision 0005).
 */
export async function settle(state: TurnState, deps: Deps): Promise<{ unknownActionId?: string; wait?: Wait }> {
  const { ledger, conversation } = deps.stores;
  const taskId = state.taskId!;
  const note = (content: string) => conversation.append(taskId, { kind: "message", message: { role: "user", content } });
  let wait: Wait | undefined;

  for (const stuck of ledger.forTask(taskId, ["submitted"])) ledger.move(stuck, "unknown");

  for (const action of ledger.forTask(taskId, ["unknown"])) {
    const tool = deps.tools.get(action.tool)!;
    const task = deps.stores.tasks.get(taskId)!;
    let found: ToolOutcome | undefined;
    try {
      found = await deps.tracer.span(state.turnId, `check_tool ${action.tool}`, { [ATTR.toolName]: action.tool, [ATTR.intentKey]: action.intentKey }, async (span) => {
        const out = await tool.check!(contextFor(task, deps, action.intentKey));
        span.set({ "harness.check.found": Boolean(out) });
        return out;
      });
    } catch {
      return { unknownActionId: action.id };
    }
    const summary = summaryOf(action, tool, task, deps);
    if (found) {
      ledger.move(action, "confirmed", { ...found.result, content: found.content });
      apply(taskId, found, deps);
      note(NOTES.checkedDone(action.tool, found.content));
      if (action.approvalId) state.news.push({ key: `news:${action.id}`, text: WORDS.approvedDone(summary) });
    } else {
      ledger.move(action, "failed");
      note(NOTES.checkedNotDone(action.tool));
    }
  }

  for (const action of ledger.forTask(taskId, ["approved"])) {
    const tool = deps.tools.get(action.tool)!;
    const task = deps.stores.tasks.get(taskId)!;
    const summary = summaryOf(action, tool, task, deps);
    // Two approvals can both arrive for one-per-task work (asked in different turns, answered
    // late). The first to run wins; the other is let go and the person is told.
    if (twinDone(action, tool, deps)) {
      ledger.move(action, "expired");
      note(NOTES.expired(summary));
      state.news.push({ key: `news:${action.id}`, text: WORDS.notTwice(summary) });
      continue;
    }
    if (action.approvalId && !ledger.consume(action.approvalId, action.argsHash)) {
      ledger.move(action, "expired");
      note(NOTES.expired(summary));
      state.news.push({ key: `news:${action.id}`, text: WORDS.approvalExpired(summary) });
      continue;
    }
    const ran = await deps.tracer.span(
      state.turnId,
      `execute_tool ${action.tool}`,
      { [ATTR.operation]: "execute_tool", [ATTR.toolName]: action.tool, [ATTR.intentKey]: action.intentKey, "harness.approved": true },
      async (span) => {
        const out = await execute(action, tool, tool.input.parse(action.args), task, deps);
        span.set({ [ATTR.actionState]: deps.stores.ledger.get(action.id)?.state });
        return out;
      },
    );
    if (ran.effect.unknownActionId) return { unknownActionId: ran.effect.unknownActionId };
    note(ran.isError ? NOTES.approvedFailed(summary, ran.content) : NOTES.approved(summary, ran.content));
    state.news.push({ key: `news:${action.id}`, text: ran.isError ? WORDS.approvedFailed(summary) : WORDS.approvedDone(summary) });
    wait ??= ran.effect.wait;
  }
  return wait ? { wait } : {};
}

/**
 * Why a second call to a one-per-task tool can't go ahead (decision 0018), or nothing if it can.
 * The same call again is not a second one: the ledger answers that from its intent key.
 */
function oneOnly(tool: Tool, intentKey: string, task: Task, state: TurnState, deps: Deps): string | undefined {
  const underWay = deps.stores.ledger
    .forTask(task.id, ["approved", "submitted", "confirmed", "unknown"])
    .find((a) => a.tool === tool.name && a.intentKey !== intentKey);
  if (underWay) return `This task already has a ${tool.name} that is done or under way, and it allows one. Don't make another; tell the person what was done.`;
  state.prepared ??= new Map();
  const earlier = state.prepared.get(tool.name);
  if (earlier && earlier !== intentKey) return `You already prepared one ${tool.name} this turn, and a task allows one. If you aren't sure which the person wants, ask them instead of preparing several.`;
  state.prepared.set(tool.name, intentKey);
  return undefined;
}

/** A one-per-task action whose twin already ran, found when its approval arrives late. */
function twinDone(action: Action, tool: Tool, deps: Deps): boolean {
  return (
    tool.onePerTask === true &&
    deps.stores.ledger.forTask(action.taskId, ["submitted", "confirmed", "unknown"]).some((a) => a.tool === action.tool && a.id !== action.id)
  );
}

/** The words the person approved, if they were asked; otherwise the tool's own description. */
const summaryOf = (action: Action, tool: Tool, task: Task, deps: Deps): string =>
  (action.approvalId ? deps.stores.ledger.approval(action.approvalId)?.summary : undefined) ??
  tool.describe?.(tool.input.parse(action.args), task) ??
  `use ${action.tool}`;
