import type Anthropic from "@anthropic-ai/sdk";
import { MAX_MODEL_CALLS_PER_TURN, MAX_TURN_MS } from "../core/limits";
import type { MessageParam } from "../core/types";
import { textOf } from "../model/model";
import { ATTR } from "../trace/tracer";
import { type ToolResult, type UseEffect, runUse, settle } from "./actions";
import { AGENT_SYSTEM } from "./prompts";
import type { Deps, LoopStep, LoopStop, TurnState } from "./runner";
import { compactTask, tooLong } from "./summarize";

type ToolUse = Anthropic.Beta.Messages.BetaToolUseBlock;
type BlockParam = Anthropic.Beta.Messages.BetaContentBlockParam;

/** Model, tools, model, within one budget per turn (decisions 0002, 0008). */
export const agentLoop: LoopStep = {
  name: "agent_loop",
  mayGoTo: ["exit"],
  async run(state, deps) {
    state.stop = await loop(state, deps);
    return { kind: "next", to: "exit" };
  },
};

async function loop(state: TurnState, deps: Deps): Promise<LoopStop> {
  const settled = await settle(state, deps);
  if (settled.unknownActionId) return { kind: "unknown", actionId: settled.unknownActionId };
  if (settled.wait) return { kind: "waiting", wait: settled.wait };

  const { conversation } = deps.stores;
  const taskId = state.taskId!;
  const tools = deps.tools.specs();

  let squeezed = false;
  for (;;) {
    const spent = deps.clock.now().getTime() - state.budget.startedAt;
    if (state.budget.modelCalls >= MAX_MODEL_CALLS_PER_TURN || spent >= MAX_TURN_MS) return { kind: "budget" };

    // A failed summary is not the end: the full transcript may still fit.
    if (await compactTask(state, deps).catch(() => false)) continue;

    const response = await deps.tracer.span(state.turnId, `chat ${deps.model.name}`, { [ATTR.operation]: "chat", [ATTR.model]: deps.model.name, [ATTR.taskId]: taskId }, async (span) => {
      const out = await deps.model.complete({ purpose: "agent", system: AGENT_SYSTEM, messages: conversation.messages(taskId), tools });
      span.set({
        [ATTR.inputTokens]: out.usage.inputTokens,
        [ATTR.outputTokens]: out.usage.outputTokens,
        [ATTR.cacheReadTokens]: out.usage.cacheReadTokens,
        [ATTR.cacheWriteTokens]: out.usage.cacheWriteTokens,
        [ATTR.finishReason]: [out.stopReason],
        "harness.compactions": out.usage.compactions,
        [ATTR.toolCalls]: out.content.filter((b) => b.type === "tool_use").map((b) => (b as ToolUse).name),
        [ATTR.responseModel]: out.model,
        ...(out.fellBackFrom ? { [ATTR.fellBackFrom]: out.fellBackFrom } : {}),
        ...(out.usage.costUsd != null ? { [ATTR.costUsd]: out.usage.costUsd } : {}),
      });
      return out;
    }).catch(async (error: Error) => {
      // The model said it doesn't fit: summarize once and go again (decision 0029).
      if (squeezed || !tooLong(error) || !(await compactTask(state, deps, true))) throw error;
      squeezed = true;
      return undefined;
    });
    if (!response) continue;
    state.budget.modelCalls++;

    // Saved exactly as returned, thinking blocks included, and sent back unchanged (decision 0008).
    conversation.append(taskId, { kind: "message", message: { role: "assistant", content: response.content as BlockParam[] } });

    switch (response.stopReason) {
      case "end_turn":
        return { kind: "plan_finished", text: textOf(response.content) };
      // Only seen with pause_after_compaction, which we leave off; carrying on is right either way.
      case "pause_turn":
      case "compaction":
        continue;
      case "tool_use": {
        const uses = response.content.filter((b): b is ToolUse => b.type === "tool_use");
        // Some providers say "tool calls" and send none. That is a finished answer, not a call.
        if (uses.length === 0) return { kind: "plan_finished", text: textOf(response.content) };
        const stop = await answer(uses, state, deps);
        if (stop) return stop;
        continue;
      }
      case "refusal":
        return { kind: "failed", reason: "this is something I can't help with" };
      default:
        return { kind: "failed", reason: `the model stopped early (${response.stopReason})` };
    }
  }
}

/**
 * Answers every tool call in one message, as the API expects. Reads run at the same time; writes
 * run one at a time, in order (decision 0004).
 */
async function answer(uses: ToolUse[], state: TurnState, deps: Deps): Promise<LoopStop | undefined> {
  const isRead = (use: ToolUse) => deps.tools.get(use.name)?.kind === "read";
  const effects = new Map<string, UseEffect>();
  await Promise.all(uses.filter(isRead).map(async (use) => effects.set(use.id, await runUse(use, state, deps))));
  for (const use of uses.filter((u) => !isRead(u))) effects.set(use.id, await runUse(use, state, deps));

  const ordered = uses.map((use) => effects.get(use.id)!);
  const results: ToolResult[] = ordered.map((e) => e.result);
  deps.stores.conversation.append(state.taskId!, { kind: "message", message: { role: "user", content: results } as MessageParam });

  const unknown = ordered.find((e) => e.unknownActionId);
  if (unknown) return { kind: "unknown", actionId: unknown.unknownActionId! };
  const approvalIds = ordered.flatMap((e) => (e.approvalId ? [e.approvalId] : []));
  if (approvalIds.length) return { kind: "approval", approvalIds };
  const wait = ordered.find((e) => e.wait)?.wait;
  if (wait) return { kind: "waiting", wait };
  const cannot = ordered.find((e) => e.cannot)?.cannot;
  if (cannot) return { kind: "cannot", ...cannot };
  return undefined;
}
