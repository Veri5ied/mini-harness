import { textOf } from "../model/model";
import { CRISIS_REPLY, mayBeCrisis } from "../safety/crisis";
import type { ToolRegistry } from "../tools/tool";
import { ATTR } from "../trace/tracer";
import { type TriageDecision, jsonSchemaOf, triageSchemaFor, triageSystem } from "./prompts";
import type { LoopStep } from "./runner";
import { WORDS } from "./words";

/** New task, an open task, or a plain reply. One message per turn, oldest first. */
export function triageStep(tools: ToolRegistry): LoopStep {
  const facts = tools.facts();
  const system = triageSystem(facts);
  const schema = triageSchemaFor(facts);
  const format = jsonSchemaOf(schema);
  const known = new Set(facts.map((f) => f.name));

  return {
  name: "triage",
  mayGoTo: ["context"],
  async run(state, deps) {
    const { stores } = deps;
    const item = stores.inbox.untaken(state.ownerId)[0];
    if (!item) return { kind: "end" };
    const text = String(item.body.text ?? "");

    // Before any model call: a crisis gets help, and nothing else happens on this message.
    if (mayBeCrisis(text)) {
      await deps.tracer.span(state.turnId, "guard crisis", { "harness.guard": "crisis" }, async () => {
        stores.db.tx(() => {
          stores.outbox.enqueue({ key: `reply:${item.id}`, ownerId: state.ownerId, taskId: null, text: CRISIS_REPLY });
          stores.inbox.consume(item.id);
        });
      });
      return { kind: "end" };
    }

    const open = stores.tasks.open(state.ownerId);

    const decision = await deps.tracer.span(state.turnId, "chat triage", { [ATTR.operation]: "chat", [ATTR.model]: deps.model.name }, async (span) => {
      const listed = open.length
        ? open.map((t) => `- ${t.id}: ${t.title} (${t.state}${t.wait ? `, waiting for ${t.wait.for}` : ""})`).join("\n")
        : "(none)";
      const response = await deps.model.complete({
        purpose: "triage",
        system,
        format,
        messages: [{ role: "user", content: `Open tasks:\n${listed}\n\nNew message from the person:\n${text}` }],
      });
      state.budget.modelCalls++;
      span.set({
        [ATTR.inputTokens]: response.usage.inputTokens,
        [ATTR.outputTokens]: response.usage.outputTokens,
        [ATTR.cacheReadTokens]: response.usage.cacheReadTokens,
        [ATTR.cacheWriteTokens]: response.usage.cacheWriteTokens,
        [ATTR.finishReason]: [response.stopReason],
        ...(response.usage.costUsd != null ? { [ATTR.costUsd]: response.usage.costUsd } : {}),
      });
      const parsed = parseDecision(schema, textOf(response.content), response.stopReason);
      span.set({ [ATTR.triageDecision]: parsed?.decision ?? "unreadable" });
      return parsed;
    });

    const existing = decision?.decision === "existing_task" ? open.find((t) => t.id === decision.task_id) : undefined;

    if (existing) {
      stores.inbox.assign(item.id, existing.id);
      state.taskId = existing.id;
      return { kind: "next", to: "context" };
    }

    if (decision?.decision === "new_task" || decision?.decision === "existing_task") {
      const checks = decision.checks.filter((c) => known.has(c));
      const task = stores.db.tx(() => {
        const created = stores.tasks.create({ ownerId: state.ownerId, title: decision.title || text.slice(0, 80), checks });
        stores.conversation.append(created.id, { kind: "message", message: { role: "user", content: text } });
        stores.inbox.consume(item.id);
        return created;
      });
      state.taskId = task.id;
      return { kind: "next", to: "context" };
    }

    stores.db.tx(() => {
      stores.outbox.enqueue({
        key: `reply:${item.id}`,
        ownerId: state.ownerId,
        taskId: null,
        text: decision?.reply || WORDS.triageUnclear(),
      });
      stores.inbox.consume(item.id);
    });
    return { kind: "end" };
  },
  };
}

function parseDecision(schema: ReturnType<typeof triageSchemaFor>, text: string, stopReason: string): TriageDecision | undefined {
  if (stopReason !== "end_turn") return undefined;
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
