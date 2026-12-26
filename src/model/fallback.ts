import type { ModelPort, ModelRequest, ModelResponse } from "./model";

/**
 * Models in order of preference (decision 0017). A call that throws (no credits, an outage, a bad
 * key, a timeout) goes to the next model with the same request; the answer says which model gave
 * it. A refusal is an answer, not a failure, so it is not passed on: Claude's own server-side
 * fallbacks handle those.
 *
 * Switching models mid-task is safe: the conversation is kept in one format, and each adapter
 * drops what its model can't read, such as another model's thinking blocks.
 */
export class FallbackModel implements ModelPort {
  readonly name: string;
  /** Any model in the chain may get the call, so the one that needs it soonest decides. */
  readonly harnessCompactAt?: number;

  constructor(private models: ModelPort[]) {
    if (models.length === 0) throw new Error("FallbackModel needs at least one model");
    this.name = models.map((m) => m.name).join(" → ");
    const limits = models.flatMap((m) => m.harnessCompactAt ?? []);
    if (limits.length) this.harnessCompactAt = Math.min(...limits);
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    const failures: string[] = [];
    for (const model of this.models) {
      try {
        const out = await model.complete(request);
        return failures.length ? { ...out, fellBackFrom: failures } : out;
      } catch (error) {
        failures.push(`${model.name}: ${(error as Error).message}`.slice(0, 300));
      }
    }
    throw new Error(`every model failed. ${failures.join(" | ")}`);
  }
}
