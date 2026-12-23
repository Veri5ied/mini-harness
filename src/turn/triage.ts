import { textOf } from "../model/model";
import { CRISIS_REPLY, mayBeCrisis } from "../safety/crisis";
import type { ToolRegistry } from "../tools/tool";
import { ATTR } from "../trace/tracer";
import { type TriageDecision, jsonSchemaOf, triageSchemaFor, triageSystem } from "./prompts";
import { MAX_MEMORY_FACTS_IN_CONTEXT } from "../core/limits";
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
      const memory = stores.memory.current(state.ownerId, MAX_MEMORY_FACTS_IN_CONTEXT);
      const remembered = memory.length ? memory.map((m) => `- ${m.key}: ${m.value}`).join("\n") : "(nothing yet)";
      const ask = [
        { role: "user" as const, content: `What you remember about the person:\n${remembered}\n\nOpen tasks:\n${listed}\n\nNew message from the person:\n${text}` },
      ];
      let response = await deps.model.complete({ purpose: "triage", system, format, messages: ask });
      state.budget.modelCalls++;
      // A model that ignores the format gets one more try, told exactly what was wrong.
      if (response.stopReason === "end_turn" && !parseDecision(schema, textOf(response.content), response.stopReason)) {
        span.set({ "harness.triage.retried": true });
        response = await deps.model.complete({
          purpose: "triage",
          system,
          format,
          messages: [...ask, { role: "assistant", content: textOf(response.content) || "(empty)" }, { role: "user", content: TRIAGE_AGAIN }],
        });
        state.budget.modelCalls++;
      }
      span.set({
        [ATTR.inputTokens]: response.usage.inputTokens,
        [ATTR.outputTokens]: response.usage.outputTokens,
        [ATTR.cacheReadTokens]: response.usage.cacheReadTokens,
        [ATTR.cacheWriteTokens]: response.usage.cacheWriteTokens,
        [ATTR.finishReason]: [response.stopReason],
        [ATTR.responseModel]: response.model,
        ...(response.fellBackFrom ? { [ATTR.fellBackFrom]: response.fellBackFrom } : {}),
        ...(response.usage.costUsd != null ? { [ATTR.costUsd]: response.usage.costUsd } : {}),
      });
      const parsed = parseDecision(schema, textOf(response.content), response.stopReason);
      span.set({ [ATTR.triageDecision]: parsed?.decision ?? "unreadable" });
      return parsed;
    });

    // Saved by code, before anything is said, so "I'll remember that" is only ever true (decision 0018).
    const facts = (decision?.remember ?? [])
      .map((f) => ({ key: keyOf(f.key), value: f.value.trim().slice(0, 300) }))
      .filter((f) => f.key && f.value)
      .slice(0, 5);
    if (facts.length) {
      await deps.tracer.span(state.turnId, "remember", { "harness.memory.keys": facts.map((f) => f.key) }, async () => {
        stores.db.tx(() => {
          for (const f of facts) stores.memory.remember(state.ownerId, f.key, f.value, null);
        });
      });
    }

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

const keyOf = (key: string) =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);

const TRIAGE_AGAIN = "That could not be read. Reply with only the JSON object the schema describes: no other text, no code fences.";

/**
 * The decision, from a model that may wrap its JSON in prose or code fences. Only an object that
 * passes the schema counts.
 */
export function parseDecision(schema: ReturnType<typeof triageSchemaFor>, text: string, stopReason: string): TriageDecision | undefined {
  if (stopReason !== "end_turn") return undefined;
  for (const candidate of [text, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)]) {
    try {
      const value = JSON.parse(candidate);
      // A model that leaves out "remember" told us nothing to save; the rest still counts.
      if (value && typeof value === "object" && !("remember" in value)) value.remember = [];
      const parsed = schema.safeParse(value);
      if (parsed.success) return parsed.data;
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}
