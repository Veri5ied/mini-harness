import type { Here } from "./core/place";
import { CRASH_BACKOFF_MAX_MS, CRASH_BACKOFF_MS, LEASE_MS, SUMMARY_RETRY_MS } from "./core/limits";
import type { Clock } from "./core/util";
import { newId } from "./core/util";
import type { ModelPort } from "./model/model";
import type { Db } from "./store/db";
import { type OutboxMessage, type Stores, storesOf } from "./store/stores";
import { type DomainPack, type Services, ToolRegistry } from "./tools/tool";
import { Tracer } from "./trace/tracer";
import { agentLoop } from "./turn/agentLoop";
import { context } from "./turn/context";
import { exit } from "./turn/exit";
import { type Deps, type LoopStep, type StepName, type TurnState, runTurn } from "./turn/runner";
import { summarizeThread } from "./turn/summarize";
import { triageStep } from "./turn/triage";
import { nextTime } from "./domains/reminders";
import { WORDS } from "./turn/words";

/** Where messages to the person go: WhatsApp, push, or a log in development. */
export interface Sender {
  send(message: OutboxMessage): Promise<void>;
}

export interface HarnessOptions {
  /** The harness's database: `openDb(path)` on Node, a Durable Object's SQL on Cloudflare. */
  db: Db;
  model: ModelPort;
  packs: DomainPack[];
  services: Services;
  clock: Clock;
  sender?: Sender;
  log?: (event: Record<string, unknown>) => void;
  /** Each person's IANA time zone. Defaults to DEFAULT_TIME_ZONE, then Africa/Lagos. */
  timeZoneOf?: (ownerId: string) => string;
  /** Where each person is, from their device, if they shared it (decision 0028). */
  hereOf?: (ownerId: string) => Here | undefined;
}

const DEFAULT_TIME_ZONE = globalThis.process?.env?.DEFAULT_TIME_ZONE ?? "Africa/Lagos";

/** Turns that crash this many times in a row fail the task instead of retrying forever. */
const MAX_CRASHES_IN_A_ROW = 3;

export class Harness {
  readonly stores: Stores;
  readonly tracer: Tracer;
  readonly tools: ToolRegistry;
  private deps: Deps;
  private steps: Record<StepName, LoopStep>;
  private ticking = false;

  constructor(private options: HarnessOptions) {
    const db = options.db;
    this.stores = storesOf(db, options.clock);
    this.tracer = new Tracer(db, options.clock);
    this.tools = new ToolRegistry(options.packs);
    // Built-in services run on the harness's own database, so they are always connected (decision 0022).
    // They join the caller's own object rather than a copy: a service the host connects later, such
    // as web search once a key is picked, must reach the tools.
    const services = Object.assign(options.services, { reminders: this.stores.reminders, lists: this.stores.lists, chat: this.stores.thread });
    this.deps = {
      stores: this.stores,
      model: options.model,
      tools: this.tools,
      services,
      tracer: this.tracer,
      clock: options.clock,
      timeZoneOf: options.timeZoneOf ?? (() => DEFAULT_TIME_ZONE),
      ...(options.hereOf ? { hereOf: options.hereOf } : {}),
    };
    this.steps = { triage: triageStep(this.tools), context, agent_loop: agentLoop, exit };
  }

  // ---------- inputs: each goes into the inbox once, then a tick runs it (decision 0006) ----------

  receiveMessage(input: { ownerId: string; messageId: string; text: string }) {
    return this.stores.inbox.add({
      ownerId: input.ownerId,
      taskId: null,
      kind: "user_message",
      body: { text: input.text },
      dedupeKey: `msg:${input.ownerId}:${input.messageId}`,
    });
  }

  /** A reply from outside, routed to the task whose action opened that thread. */
  receiveExternalReply(input: { source: string; threadId: string; messageId: string; from?: string; text: string }) {
    const action = this.stores.ledger.byThread(input.threadId);
    const task = action && this.stores.tasks.get(action.taskId);
    if (!task || (task.state !== "waiting" && task.state !== "active")) return { added: false, reason: "no open task is waiting on this thread" };
    const added = this.stores.inbox.add({
      ownerId: task.ownerId,
      taskId: task.id,
      kind: "external_reply",
      body: { source: input.source, threadId: input.threadId, from: input.from ?? String(action.result?.to ?? "them"), text: input.text },
      dedupeKey: `ext:${input.source}:${input.messageId}`,
    });
    return { ...added, taskId: task.id };
  }

  decideApproval(input: { ownerId: string; approvalId: string; decision: "approved" | "declined" }) {
    const approval = this.stores.ledger.approval(input.approvalId);
    if (!approval || approval.ownerId !== input.ownerId) return { added: false, reason: "no such approval" };
    if (approval.decision) return { added: false, reason: "already answered" };
    const action = this.stores.ledger.get(approval.actionId)!;
    return this.stores.inbox.add({
      ownerId: input.ownerId,
      taskId: action.taskId,
      kind: "approval_decision",
      body: { approvalId: input.approvalId, decision: input.decision },
      dedupeKey: `apr:${input.approvalId}`,
    });
  }

  // ---------- the clock ----------

  /** Fires due timers, runs every turn that has work, then delivers messages. Safe to call often. */
  async tick(): Promise<{ turns: number }> {
    if (this.ticking) return { turns: 0 };
    this.ticking = true;
    try {
      this.fireTimers();
      this.sendReminders();
      let turns = 0;
      const heard = new Set<string>();
      for (const key of this.workKeys()) {
        if (!(await this.runKey(key))) continue;
        turns++;
        const id = key.slice(key.indexOf(":") + 1);
        const ownerId = key.startsWith("owner:") ? id : this.stores.tasks.get(id)?.ownerId;
        if (ownerId) heard.add(ownerId);
      }
      await this.deliver();
      await this.summarizeThreads(heard);
      return { turns };
    } finally {
      this.ticking = false;
    }
  }

  /** Ticks until nothing is left to do. For tests and scripts. */
  async settle(maxTicks = 20): Promise<void> {
    for (let i = 0; i < maxTicks; i++) if ((await this.tick()).turns === 0) return;
    throw new Error(`still busy after ${maxTicks} ticks`);
  }

  /** Owners whose last summary failed, and when to try again. */
  private summaryRetry = new Map<string, number>();

  /**
   * Keeps long chats short for the model (decision 0029). It runs once replies are out and nobody
   * is waiting; a failure only means more is read word for word, or searched, next time.
   */
  private async summarizeThreads(owners: Set<string>): Promise<void> {
    const now = this.options.clock.now().getTime();
    for (const ownerId of owners) {
      if (this.stores.inbox.pendingKeys().length) return;
      if ((this.summaryRetry.get(ownerId) ?? 0) > now) continue;
      try {
        await summarizeThread(ownerId, newId("turn"), this.deps);
        this.summaryRetry.delete(ownerId);
      } catch (error) {
        this.summaryRetry.set(ownerId, now + SUMMARY_RETRY_MS);
        this.options.log?.({ summary: ownerId, error: (error as Error).message });
      }
    }
  }

  /** Each due reminder goes out once, in the harness's own words, with no model call. */
  private sendReminders(): void {
    for (const r of this.stores.reminders.due()) {
      const next = r.repeat === "none" ? undefined : nextTime(new Date(r.fireAt), r.repeat, this.deps.timeZoneOf(r.ownerId), this.options.clock.now());
      this.stores.db.tx(() => {
        // Keyed by its time too, so a repeating reminder goes out once at each time, never twice.
        this.stores.outbox.enqueue({ key: `reminder:${r.id}:${r.fireAt}`, ownerId: r.ownerId, taskId: null, text: WORDS.reminder(r.text) });
        if (next) this.stores.reminders.moveTo(r.id, next);
        else this.stores.reminders.markSent(r.id);
      });
    }
  }

  private fireTimers(): void {
    for (const timer of this.stores.timers.due()) {
      this.stores.db.tx(() => {
        this.stores.inbox.add({ ownerId: timer.ownerId, taskId: timer.taskId, kind: "timer", body: { kind: timer.kind }, dedupeKey: `timer:${timer.key}` });
        this.stores.timers.markFired(timer.key);
      });
    }
  }

  /**
   * Keys whose last turn crashed, and when they may run again. In memory: after a restart a key
   * gets one early try, which is what a restart is for.
   */
  private backoff = new Map<string, { crashes: number; until: number }>();

  private workKeysIgnoringBackoff(): string[] {
    const keys = new Set(this.stores.inbox.pendingKeys());
    for (const task of this.stores.tasks.active()) if (!this.stores.leases.held(`task:${task.id}`)) keys.add(`task:${task.id}`);
    return [...keys];
  }

  /** Inbox work, plus tasks left active by a turn that crashed (decision 0003). */
  private workKeys(): string[] {
    const keys = this.workKeysIgnoringBackoff();
    const now = this.options.clock.now().getTime();
    return keys.filter((key) => (this.backoff.get(key)?.until ?? 0) <= now);
  }

  private async runKey(key: string): Promise<boolean> {
    const turnId = newId("turn");
    if (!this.stores.leases.acquire(key, turnId, LEASE_MS)) return false;
    const [scope, id] = key.split(":") as ["owner" | "task", string];
    const task = scope === "task" ? this.stores.tasks.get(id) : undefined;
    const ownerId = scope === "owner" ? id : task?.ownerId;
    if (!ownerId) {
      this.stores.leases.release(key, turnId);
      return false;
    }
    const state: TurnState = {
      turnId,
      ownerId,
      ...(task ? { taskId: task.id } : {}),
      news: [],
      budget: { modelCalls: 0, startedAt: this.options.clock.now().getTime() },
    };
    try {
      const { outcome, ran } = await this.tracer.span(turnId, "invoke_agent kid", { "gen_ai.operation.name": "invoke_agent", "harness.turn.key": key }, async (span) => {
        const out = await runTurn(state, task ? "context" : "triage", this.steps, this.deps);
        span.set({ "harness.outcome": out.outcome.kind, "harness.task.id": state.taskId ?? null, "harness.loop_steps": out.ran.join(",") });
        return out;
      });
      if (state.taskId) this.stores.conversation.append(state.taskId, { kind: "event", event: { type: "turn_ended", turn: turnId, outcome: outcome.kind } });
      this.options.log?.({ turnId, key, outcome: outcome.kind, ran, taskId: state.taskId });
      this.backoff.delete(key);
      if (state.taskId) this.backoff.delete(`task:${state.taskId}`);
      return true;
    } catch (error) {
      this.options.log?.({ turnId, key, error: (error as Error).message });
      // The task the turn reached waits too, whichever key ran it, so it can't rerun at once.
      const keys = state.taskId ? [key, `task:${state.taskId}`] : [key];
      const crashes = Math.max(...keys.map((k) => this.backoff.get(k)?.crashes ?? 0)) + 1;
      const wait = Math.min(CRASH_BACKOFF_MS * 2 ** (crashes - 1), CRASH_BACKOFF_MAX_MS);
      for (const k of keys) this.backoff.set(k, { crashes, until: this.options.clock.now().getTime() + wait });
      if (state.taskId) this.recordCrash(state.taskId, turnId, error as Error);
      else if (crashes >= MAX_CRASHES_IN_A_ROW) this.giveUpOnMessage(key, ownerId, error as Error);
      return true;
    } finally {
      this.stores.leases.release(key, turnId);
      if (state.taskId && key !== `task:${state.taskId}`) this.stores.leases.release(`task:${state.taskId}`, turnId);
    }
  }

  /**
   * A new message whose turn keeps crashing before any task exists, most often because the model
   * can't be reached. Tell the person, and let the message go rather than retry it forever.
   */
  private giveUpOnMessage(key: string, ownerId: string, error: Error): void {
    const item = this.stores.inbox.untaken(ownerId)[0];
    if (item) {
      this.stores.db.tx(() => {
        this.stores.outbox.enqueue({ key: `unreachable:${item.id}`, ownerId, taskId: null, text: WORDS.unreachable(error.message, this.options.model.name) });
        this.stores.inbox.consume(item.id);
      });
    }
    this.backoff.delete(key);
  }

  private recordCrash(taskId: string, turnId: string, error: Error): void {
    const { conversation, tasks, outbox } = this.stores;
    conversation.append(taskId, { kind: "event", event: { type: "turn_crashed", turn: turnId, error: error.message } });
    const recent = conversation.events(taskId).filter((e) => e.type === "turn_crashed" || e.type === "turn_ended").slice(-MAX_CRASHES_IN_A_ROW);
    const task = tasks.get(taskId);
    if (task && recent.length === MAX_CRASHES_IN_A_ROW && recent.every((e) => e.type === "turn_crashed")) {
      this.stores.db.tx(() => {
        tasks.update(task, { state: "failed", wait: null });
        outbox.enqueue({ key: `failed:${taskId}`, ownerId: task.ownerId, taskId, text: WORDS.crashed(task.title) });
      });
    }
  }

  private async deliver(): Promise<void> {
    if (!this.options.sender) return;
    // A failed send holds back only that owner's later messages, so theirs stay in order and
    // everyone else's still go out. The next tick tries again.
    const blocked = new Set<string>();
    for (const message of this.stores.outbox.unsent()) {
      if (blocked.has(message.ownerId)) continue;
      try {
        await this.options.sender.send(message);
        this.stores.outbox.markSent(message.key);
      } catch (error) {
        blocked.add(message.ownerId);
        this.options.log?.({ deliver: message.key, error: (error as Error).message });
      }
    }
  }

  /**
   * When the clock next has work, for a host that sleeps between wakes, such as a Durable Object
   * alarm (decision 0025). Undefined when nothing is scheduled.
   */
  nextWake(): Date | undefined {
    const times: number[] = [];
    const first = (q: string) => {
      const at = this.stores.db.get(q)?.at;
      if (at) times.push(Date.parse(String(at)));
    };
    first("SELECT MIN(fire_at) AS at FROM timers WHERE fired_at IS NULL");
    first("SELECT MIN(fire_at) AS at FROM reminders WHERE sent_at IS NULL AND cancelled_at IS NULL");
    first("SELECT MIN(until) AS at FROM leases");
    // Backoff counts only while that key still has work, or a finished key would wake it again.
    const pending = new Set(this.workKeysIgnoringBackoff());
    for (const [key, b] of this.backoff) if (pending.has(key)) times.push(b.until);
    // Unsent messages count only when there is a sender: with none, the page reads them itself.
    if (this.stores.inbox.pendingKeys().length || (this.options.sender && this.stores.outbox.unsent().length)) times.push(this.options.clock.now().getTime());
    return times.length ? new Date(Math.min(...times)) : undefined;
  }

  modelName(): string {
    return this.options.model.name;
  }

  now(): Date {
    return this.options.clock.now();
  }

  close(): void {
    this.stores.db.close();
  }
}
