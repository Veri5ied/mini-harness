import type { ContentBlock } from "../core/types";
import type { ModelPort, ModelRequest, ModelResponse } from "./model";

type Step = (request: ModelRequest) => ModelResponse;

/**
 * A model that answers from a script, so tests are fast and give the same result every time.
 * Each call takes the next step for its purpose; a test fails loudly if the script runs out.
 */
export class ScriptedModel implements ModelPort {
  readonly name = "scripted";
  harnessCompactAt?: number;
  readonly requests: ModelRequest[] = [];
  private queues: Record<ModelRequest["purpose"], Step[]> = { triage: [], agent: [], care: [], summary: [] };

  triage(...steps: (Step | ModelResponse)[]): this {
    this.queues.triage.push(...steps.map(asStep));
    return this;
  }

  agent(...steps: (Step | ModelResponse)[]): this {
    this.queues.agent.push(...steps.map(asStep));
    return this;
  }

  care(...steps: (Step | ModelResponse)[]): this {
    this.queues.care.push(...steps.map(asStep));
    return this;
  }

  summary(...steps: (Step | ModelResponse)[]): this {
    this.queues.summary.push(...steps.map(asStep));
    return this;
  }

  left(purpose: ModelRequest["purpose"]): number {
    return this.queues[purpose].length;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(request));
    const step = this.queues[request.purpose].shift();
    if (!step) throw new Error(`the script has no ${request.purpose} answer left`);
    return step(request);
  }
}

const asStep = (step: Step | ModelResponse): Step => (typeof step === "function" ? step : () => step);

const response = (stopReason: string, content: ContentBlock[]): ModelResponse => ({
  stopReason,
  content,
  model: "scripted",
  usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, compactions: 0 },
});

let calls = 0;

export const say = (text: string): ModelResponse =>
  response("end_turn", [{ type: "text", text, citations: null } as ContentBlock]);

export const call = (...uses: { name: string; input: Record<string, unknown> }[]): ModelResponse =>
  response(
    "tool_use",
    uses.map((use) => ({ type: "tool_use", id: `toolu_${++calls}`, name: use.name, input: use.input }) as ContentBlock),
  );

export const json = (value: Record<string, unknown>): ModelResponse => say(JSON.stringify(value));

export const refuse = (): ModelResponse => response("refusal", []);

/** A reply whose request crossed the compaction threshold: the summary block comes first. */
export const compactedThen = (summary: string, then: ModelResponse): ModelResponse => ({
  ...then,
  content: [{ type: "compaction", content: summary } as unknown as ContentBlock, ...then.content],
  usage: { ...then.usage, compactions: 1 },
});
