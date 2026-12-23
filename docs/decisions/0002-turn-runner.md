# 0002 Four loop steps run by one turn runner

**Question:** What runs between "a message arrived" and "Kid replied"?

**Options:** let the model drive everything; a fixed pipeline; small steps that each say where to go next.

**What the leaders do:** every SDK runs the same model/tool loop and differs in the caps and gates
around it: step and spend limits, hooks in code, typed results.

**Decision:** a turn runner runs loop steps, and each step returns `next`, `wait` or `end`.

1. **triage:** new task, existing task, or a plain reply
2. **context:** read the task and its inbox, and write a dated note into the conversation
3. **agent_loop:** call the model, run its tools, within a budget
4. **exit:** check the result in code, then done, wait, fail, or one more try

Each step lists where it may go (`mayGoTo`). The runner refuses any other move and stops after
`MAX_LOOP_STEPS_PER_TURN`. Every input (a message, a venue reply, an approval, a timer) goes
through the same runner, so the caps and gates always apply.

**Cost:** more structure than a bare loop. It pays for itself the first time a wake skips a check.
