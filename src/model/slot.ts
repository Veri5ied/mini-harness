import type { ModelPort, ModelRequest, ModelResponse } from "./model";

/**
 * A model that can be swapped while the harness runs, for the playground's model picker. Every
 * call goes to whatever model is set when it starts. Empty, a call fails like an unreachable model,
 * so the harness backs off and tells the person (decision 0003).
 */
export class ModelSlot implements ModelPort {
  constructor(private current?: ModelPort) {}

  get name(): string {
    return this.current?.name ?? "no model yet";
  }

  get harnessCompactAt(): number | undefined {
    return this.current?.harnessCompactAt;
  }

  get ready(): boolean {
    return this.current != null;
  }

  set(model: ModelPort): void {
    this.current = model;
  }

  clear(): void {
    this.current = undefined;
  }

  async complete(request: ModelRequest): Promise<ModelResponse> {
    if (!this.current) throw new Error("no model chosen yet: pick one in the page");
    return this.current.complete(request);
  }
}
