import { z } from "zod";
import type { Target, Task, ToolSpec, Wait } from "../core/types";
import { PERSON_GIVE_UP_MS } from "../core/limits";
import { localOf, spoken } from "../core/time";
import type { Clock } from "../core/util";
import type { MemoryStore } from "../store/stores";

/**
 * The outside services a domain pack needs, by name. Each pack declares its own service type and
 * reads it with `serviceOf`; the core never knows what is inside (decision 0013).
 */
export type Services = Record<string, unknown>;

/**
 * Thrown by a service that answered and said no, so nothing happened: the action fails at once.
 * Any other error means there was no answer, and the action is checked before anything else.
 */
export class DefiniteFailure extends Error {}

export interface ToolContext {
  task: Task;
  clock: Clock;
  services: Services;
  memory: MemoryStore;
  /** The action's intent key, passed on to the outside service as its idempotency key. */
  idempotencyKey: string;
  /** The person's IANA time zone, e.g. "Africa/Lagos". */
  timeZone: string;
  /** What the person themselves wrote, earlier in the chat and in this task, oldest first: never tool results or outside replies. */
  said: string[];
}

export interface ToolOutcome {
  /** What the model reads. */
  content: string;
  isError?: boolean;
  /** Facts for the task. Only tools and the harness write facts (decision 0007). */
  facts?: Record<string, unknown>;
  /** People or things Kid may act on from now on (decision 0010). */
  targets?: Target[];
  /** Kept on the action, for example a message's thread ID. */
  result?: Record<string, unknown>;
  /** The task must wait for an outside reply after this. */
  /** Stop the turn and wait: for a reply from outside (with its thread), or for the person's answer. */
  wait?:
    | { kind?: "external_reply"; for: string; subscription: NonNullable<Wait["subscription"]>; giveUpAfterMs: number }
    | { kind: "person"; for: string; question: string; giveUpAfterMs: number };
  /** Ends the task as not done: why, and what was found that the person can still use. */
  cannot?: { reason: string; found: string };
}

export interface FactSpec {
  name: string;
  /** What the fact means, for triage to choose success checks. */
  meaning: string;
}

/**
 * - `read` tools run freely.
 * - `write` tools go through the ledger (decision 0004) and ask first when `approval` is "always".
 */
export interface Tool<I = any> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  kind: "read" | "write";
  approval: "never" | "always";
  /** Changes something other people see. A task gets no second try after one is sent (decision 0007). */
  external: boolean;
  /**
   * A task does this at most once, like one booking for one request (decision 0018). The harness
   * refuses a second in the same turn, and one after the first is done or under way, whatever the
   * model asks. A new one in a later turn replaces any the person hasn't answered.
   */
  onePerTask?: boolean;
  /** Facts this tool can put on a task. */
  produces?: FactSpec[];
  /** The exact action, as the person sees it before approving. */
  describe?(input: I, task: Task): string;
  /** Refuses inputs the code does not allow, whatever the model asked (decision 0010). */
  guard?(input: I, task: Task): string | undefined;
  run(input: I, ctx: ToolContext): Promise<ToolOutcome>;
  /** Asks the outside service whether a call with this key happened. Required for `write` tools. */
  check?(ctx: ToolContext): Promise<ToolOutcome | undefined>;
}

/** A domain: its tools and nothing else. The core loads any number of them. */
export interface DomainPack {
  name: string;
  tools: Tool[];
}

/** Facts the harness itself writes, whatever the domain. */
export const CORE_FACTS: FactSpec[] = [
  { name: "external_reply", meaning: "someone Kid messaged on the person's behalf has replied" },
];

export function serviceOf<T>(ctx: ToolContext, name: string): T {
  const service = ctx.services[name];
  if (service === undefined) throw new Error(`no "${name}" service is configured`);
  return service as T;
}

export const targetsOf = (task: Task): Target[] => (task.facts.targets as Target[] | undefined) ?? [];

export const targetIn = (task: Task, id: string, kind?: string): Target | undefined =>
  targetsOf(task).find((t) => t.id === id && (kind === undefined || t.kind === kind));

export const unknownTarget = (id: string) =>
  `${id} is not something a search returned for this task. Search first, and use an id from its results.`;

/**
 * Strict tools take a subset of JSON Schema: numeric and length limits are refused. They stay in
 * the Zod schema, which checks every input before a tool runs.
 */
const UNSUPPORTED = new Set(["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "minItems", "maxItems"]);

export function strictSubset(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strictSubset);
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(Object.entries(node).filter(([k]) => !UNSUPPORTED.has(k)).map(([k, v]) => [k, strictSubset(v)]));
}

export function specOf(tool: Tool): ToolSpec {
  const schema = strictSubset(z.toJSONSchema(tool.input)) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: tool.name,
    description: tool.description,
    input_schema: schema as ToolSpec["input_schema"],
    strict: true,
    // Streamed calls send tool inputs as they're written. The Zod check catches a cut-off input.
    eager_input_streaming: true,
  };
}

export class ToolRegistry {
  private byName = new Map<string, Tool>();

  constructor(packs: DomainPack[]) {
    // The core pack is always there, so no set of domains can forget it.
    for (const tool of [CORE_PACK, ...packs].flatMap((pack) => pack.tools)) {
      if (this.byName.has(tool.name)) throw new Error(`two packs define ${tool.name}`);
      if (tool.kind === "write" && !tool.check) throw new Error(`${tool.name} changes something and needs check()`);
      this.byName.set(tool.name, tool);
    }
  }

  get(name: string): Tool | undefined {
    return this.byName.get(name);
  }

  /** Sorted, so the list is the same bytes on every call and stays in the prompt cache (decision 0008). */
  specs(): ToolSpec[] {
    return [...this.byName.values()].sort((a, b) => a.name.localeCompare(b.name)).map(specOf);
  }

  /** Every fact a task can be checked for: the core's and each tool's. */
  facts(): FactSpec[] {
    const all = [...CORE_FACTS, ...[...this.byName.values()].flatMap((t) => t.produces ?? [])];
    return [...new Map(all.map((f) => [f.name, f])).values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}

// ---------- the core pack: tools every domain needs ----------

const askInput = z.strictObject({
  question: z.string().min(1).max(500).describe("One short question, in the person's language."),
});

/**
 * Asking the person is a wait like any other: the turn stops, the question is sent once, and their
 * next message about this task wakes it. Without it, a question would end the plan unfinished.
 */
/** Questions about what today is, never about what the person wants: the harness knows these. */
const KNOWN_TO_HARNESS =
  /\b(what('?s| is) (the |today'?s |tomorrow'?s )?date( today| tomorrow)?\b|(today|tomorrow)'?s date|exact date (for|of) (today|tomorrow)|what day is (it|today|tomorrow)|what time is it|time ?zone|your local time)/i;

const askPerson: Tool<z.infer<typeof askInput>> = {
  name: "ask_person",
  description:
    "Ask the person something only they can tell you and haven't told you, such as a choice between options, then stop. Never ask what you already have: their message, the turn note (today's date, the time, their time zone) or a tool can tell you. Their answer arrives in the next turn.",
  input: askInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(input, ctx) {
    // The harness always knows the date, the time and the person's time zone (decision 0022).
    if (KNOWN_TO_HARNESS.test(input.question)) {
      const now = ctx.clock.now();
      return {
        content: `Don't ask that: it is now ${spoken(now, ctx.timeZone)} (local ${localOf(now, ctx.timeZone)}) in ${ctx.timeZone}, the person's time zone. Use it and carry on with the tool you need.`,
        isError: true,
      };
    }
    return { content: "Asked. Stop here; their answer comes in the next turn.", wait: { kind: "person", for: "your answer", question: input.question, giveUpAfterMs: PERSON_GIVE_UP_MS } };
  },
};

const cannotInput = z.strictObject({
  reason: z.string().min(1).max(300).describe("Why it can't be done, in a short clause, e.g. \"I have no way to book hotels\"."),
  found: z.string().max(4000).describe("What you found that the person can still use, such as options or contacts. Empty if nothing."),
  next_step: z
    .string()
    .max(500)
    .describe(
      "What happens next, as a question when you can do it with your tools, e.g. \"Which one? I can message them on WhatsApp to book for you.\" Empty only when there is truly nothing more to offer.",
    ),
});

/**
 * Saying "I can't" is a tool, not a sentence (decision 0018). It ends the task as not done, and
 * the harness, not the model, says so first; what was found follows. A model that only claims
 * success never reaches the person, so this is the one way Kid's own findings survive a task that
 * can't finish.
 */
const cannotDo: Tool<z.infer<typeof cannotInput>> = {
  name: "cannot_do",
  description:
    "Use when the request can't be done the way it was asked (for example nothing here can book that kind of thing), or the world said no. Say why, what you found, and the next step: what you can still do with your tools, or what they can do. Then stop. Never claim something is done that a tool did not do.",
  input: cannotInput,
  kind: "read",
  approval: "never",
  external: false,
  async run(input) {
    const said = [input.reason.trim().replace(/[.\s]+$/, "") + ".", input.found.trim(), input.next_step.trim()].filter(Boolean).join(" ");
    // With a next step the task stays open: the answer comes back to it, with all it found.
    if (input.next_step.trim()) {
      return { content: "Told the person. Stop here; their answer comes in the next turn.", wait: { kind: "person", for: "your answer", question: said, giveUpAfterMs: PERSON_GIVE_UP_MS } };
    }
    return { content: "Noted. Stop here; the person will be told.", cannot: { reason: input.reason, found: input.found } };
  },
};

export const CORE_PACK: DomainPack = { name: "core", tools: [askPerson, cannotDo] };
