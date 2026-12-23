import { CONTINUE_AFTER_MS, MAX_SEND_BACKS_PER_TASK, RECONCILE_AFTER_MS } from "../core/limits";
import type { Task, Wait } from "../core/types";
import { addMs } from "../core/util";
import type { Deps, LoopStep } from "./runner";
import { NOTES, WORDS } from "./words";

/**
 * Turns the loop's stop into how the task ends, checked in code (decision 0007). The person hears
 * what they approved first, then what happens next. Every message has a stable key, so a rerun of
 * this step never tells them twice (decision 0004).
 */
export const exit: LoopStep = {
  name: "exit",
  mayGoTo: ["agent_loop"],
  async run(state, deps) {
    const { stores, clock } = deps;
    const task = stores.tasks.get(state.taskId!)!;
    const stop = state.stop ?? { kind: "failed", reason: "the turn ended without a result" };
    const tell = (key: string, text: string) => stores.outbox.enqueue({ key, ownerId: task.ownerId, taskId: task.id, text });

    for (const news of state.news) tell(news.key, news.text);
    state.news = [];

    switch (stop.kind) {
      case "approval": {
        const approvals = stop.approvalIds.map((id) => stores.ledger.approval(id)!);
        const giveUpAt = approvals.map((a) => a.expiresAt).sort().at(-1)!;
        // New requests replace any the person hasn't answered yet; otherwise the task would wait on
        // a question Kid no longer means (a change of mind mid-task).
        const stale = stores.ledger
          .forTask(task.id, ["proposed"])
          .flatMap((a) => (a.approvalId && !stop.approvalIds.includes(a.approvalId) ? [stores.ledger.approval(a.approvalId)!] : []))
          .filter((a) => a.decision == null);
        stores.db.tx(() => {
          for (const old of stale) if (stores.ledger.withdraw(old.id)) tell(`withdrawn:${old.id}`, WORDS.withdrawn(old.summary));
          wait(task, { kind: "approval", for: "your answer", approvalId: approvals[0]!.id, giveUpAt }, deps);
          for (const a of approvals) tell(`approval:${a.id}`, WORDS.approvalAsk(a.summary, a.id));
        });
        return { kind: "wait" };
      }

      case "waiting": {
        const w = stop.wait;
        stores.db.tx(() => {
          wait(task, w, deps);
          if (w.kind === "person") tell(`ask:${task.id}:${w.askId}`, w.question ?? WORDS.waitingFor(w.for));
          else tell(`wait:${task.id}:${w.subscription?.threadId ?? "world"}`, WORDS.waitingFor(w.for));
        });
        return { kind: "wait" };
      }

      case "unknown": {
        const at = addMs(clock.now(), RECONCILE_AFTER_MS);
        stores.db.tx(() => {
          wait(task, { kind: "reconcile", for: "word on whether the last step went through", giveUpAt: at.toISOString() }, deps, {
            key: `reconcile:${stop.actionId}:${state.turnId}`,
            kind: "reconcile",
            at,
          });
          tell(`unsure:${stop.actionId}`, WORDS.checking());
        });
        return { kind: "wait" };
      }

      case "budget": {
        const at = addMs(clock.now(), CONTINUE_AFTER_MS);
        stores.db.tx(() => {
          wait(task, { kind: "continue", for: "Kid's next turn", giveUpAt: at.toISOString() }, deps, {
            key: `continue:${task.id}:${state.turnId}`,
            kind: "continue",
            at,
          });
          tell(`longer:${task.id}`, WORDS.longer());
        });
        return { kind: "wait" };
      }

      case "failed":
        return fail(task, stop.reason, deps);

      case "cannot": {
        // cannot_do can only say "I couldn't", so Kid's own words are safe to send as they are:
        // no status line is needed to keep a false "done" out (decision 0018).
        const reason = stop.reason.trim().replace(/[.\s]+$/, "");
        const found = stop.found.trim();
        stores.db.tx(() => {
          stores.tasks.update(task, { state: "failed", wait: null });
          tell(`final:${task.id}`, found ? `${reason}. ${found}` : `${reason}.`);
        });
        return { kind: "end" };
      }

      case "plan_finished": {
        const missing = task.checks.filter((fact) => task.facts[fact] == null);
        if (missing.length === 0) {
          stores.db.tx(() => {
            stores.tasks.update(task, { state: "done", wait: null });
            tell(`final:${task.id}`, stop.text || WORDS.done());
          });
          return { kind: "end" };
        }
        const open = stores.ledger
          .forTask(task.id, ["proposed"])
          .flatMap((a) => (a.approvalId && stores.ledger.approval(a.approvalId)?.decision == null ? [stores.ledger.approval(a.approvalId)!] : []));
        if (open.length > 0) {
          const giveUpAt = open.map((a) => a.expiresAt).sort().at(-1)!;
          stores.db.tx(() => {
            wait(task, { kind: "approval", for: "your answer", approvalId: open[0]!.id, giveUpAt }, deps);
            if (stop.text) tell(`note:${task.id}:${state.turnId}`, stop.text);
          });
          return { kind: "wait" };
        }
        if (stores.ledger.forTask(task.id, ["rejected"]).length > 0) {
          stores.db.tx(() => {
            stores.tasks.update(task, { state: "cancelled", wait: null });
            tell(`final:${task.id}`, stop.text || WORDS.done());
          });
          return { kind: "end" };
        }
        // One more try is for a plan that stopped short. Not when the world already said no.
        const refusedByService = stores.ledger.forTask(task.id, ["failed"]).length > 0;
        if (task.sendBacks < MAX_SEND_BACKS_PER_TASK && !sentSomething(task, deps) && !refusedByService) {
          stores.db.tx(() => {
            stores.tasks.update(task, { sendBacks: task.sendBacks + 1 });
            stores.conversation.append(task.id, { kind: "message", message: { role: "user", content: NOTES.sendBack(missing) } });
          });
          state.stop = undefined;
          return { kind: "next", to: "agent_loop" };
        }
        // Kid's own last words are not passed on here: a model that only claims success would be
        // believed (decision 0007). A task that never needed this check shouldn't have had it.
        // The person reads this, so say what never happened in words, not the fact's name.
        const meaning = (name: string) => deps.tools.facts().find((f) => f.name === name)?.meaning ?? name;
        return fail(task, `it never got to where ${missing.map(meaning).join(", and ")}`, deps);
      }
    }
  },
};

function wait(task: Task, w: Wait, deps: Deps, timer?: { key: string; kind: "reconcile" | "continue"; at: Date }): void {
  deps.stores.tasks.update(task, { state: "waiting", wait: w });
  deps.stores.timers.set(
    timer
      ? { key: timer.key, taskId: task.id, ownerId: task.ownerId, kind: timer.kind, fireAt: timer.at }
      : { key: `give_up:${task.id}:${w.approvalId ?? w.askId ?? w.subscription?.threadId ?? w.kind}`, taskId: task.id, ownerId: task.ownerId, kind: "give_up", fireAt: new Date(w.giveUpAt) },
  );
}

function fail(task: Task, reason: string, deps: Deps) {
  deps.stores.db.tx(() => {
    deps.stores.tasks.update(task, { state: "failed", wait: null });
    deps.stores.outbox.enqueue({ key: `failed:${task.id}`, ownerId: task.ownerId, taskId: task.id, text: WORDS.failed(task.title, reason) });
  });
  return { kind: "end" } as const;
}

/** Anything others can see that was sent, or may have been: after one, a retry could repeat it. */
function sentSomething(task: Task, deps: Deps): boolean {
  return deps.stores.ledger
    .forTask(task.id, ["submitted", "confirmed", "unknown"])
    .some((action) => deps.tools.get(action.tool)?.external);
}
