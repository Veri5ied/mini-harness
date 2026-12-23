import type { Here } from "../core/place";
import { MAX_LOOP_STEPS_PER_TURN } from "../core/limits";
import type { Wait } from "../core/types";
import type { Clock } from "../core/util";
import type { ModelPort } from "../model/model";
import type { Stores } from "../store/stores";
import type { Services, ToolRegistry } from "../tools/tool";
import { ATTR, type Tracer } from "../trace/tracer";

export type StepName = "triage" | "context" | "agent_loop" | "exit";

export type Outcome = { kind: "next"; to: StepName } | { kind: "wait" } | { kind: "end" };

/** Why the agent loop stopped. Exit turns it into how the task ends (decision 0007). */
export type LoopStop =
  | { kind: "plan_finished"; text: string }
  | { kind: "approval"; approvalIds: string[] }
  | { kind: "waiting"; wait: Wait }
  | { kind: "unknown"; actionId: string }
  | { kind: "budget" }
  | { kind: "failed"; reason: string }
  | { kind: "cannot"; reason: string; found: string };

export interface Deps {
  stores: Stores;
  model: ModelPort;
  tools: ToolRegistry;
  services: Services;
  tracer: Tracer;
  clock: Clock;
  /** The person's IANA time zone. */
  timeZoneOf: (ownerId: string) => string;
  /** Where the person is, from their device, if they shared it (decision 0028). */
  hereOf?: (ownerId: string) => Here | undefined;
}

export interface TurnState {
  turnId: string;
  ownerId: string;
  taskId?: string;
  stop?: LoopStop;
  /** Results of approved actions, told to the person before anything else this turn. */
  news: { key: string; text: string }[];
  /** One budget per turn, shared by every pass through the agent loop. */
  budget: { modelCalls: number; startedAt: number };
  /** How often each tool and input was called this turn, to stop a model that loops. */
  calls?: Map<string, number>;
  /** The action each one-per-task tool prepared this turn, so a second can be refused. */
  prepared?: Map<string, string>;
}

export interface LoopStep {
  name: StepName;
  mayGoTo: StepName[];
  run(state: TurnState, deps: Deps): Promise<Outcome>;
}

export class TurnError extends Error {}

/**
 * Runs loop steps until one says wait or end (decision 0002). Every move is checked against the
 * step's `mayGoTo`, saved in the task's conversation and traced.
 */
export async function runTurn(
  state: TurnState,
  first: StepName,
  steps: Record<StepName, LoopStep>,
  deps: Deps,
): Promise<{ outcome: Outcome; ran: StepName[] }> {
  const ran: StepName[] = [];
  let at = steps[first];
  for (let i = 0; i < MAX_LOOP_STEPS_PER_TURN; i++) {
    ran.push(at.name);
    const outcome = await deps.tracer.span(state.turnId, `loop_step ${at.name}`, { [ATTR.step]: at.name }, async (span) => {
      const out = await at.run(state, deps);
      span.set({ [ATTR.outcome]: out.kind === "next" ? `next:${out.to}` : out.kind, [ATTR.taskId]: state.taskId ?? null });
      return out;
    });
    if (state.taskId) {
      deps.stores.conversation.append(state.taskId, {
        kind: "event",
        event: { type: "loop_step", turn: state.turnId, step: at.name, outcome },
      });
    }
    if (outcome.kind !== "next") return { outcome, ran };
    if (!at.mayGoTo.includes(outcome.to)) throw new TurnError(`${at.name} may not go to ${outcome.to}`);
    at = steps[outcome.to];
  }
  throw new TurnError(`the turn ran more than ${MAX_LOOP_STEPS_PER_TURN} loop steps; next would have been ${at.name}`);
}
