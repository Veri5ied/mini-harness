# Words used in this repo

- **Turn:** one run of the turn runner for one input (a message, a reply, an approval, a timer).
- **Loop step:** one of `triage`, `context`, `agent_loop`, `exit`. Not a plan step.
- **Task:** something the person asked for that needs tools. It has a state, success checks, facts
  and maybe a wait.
- **Fact:** a value on a task that only a tool or the harness writes. Success checks name facts.
- **Target:** a person or thing a tool returned for this task, and so the only things Kid may act on.
- **Action:** one row in the ledger for one thing that changes the world, keyed by its intent key.
- **Intent key:** a hash of the task, the tool and its exact arguments. Also the idempotency key
  sent to the outside service.
- **Approval:** the person's yes or no to one action, bound to its exact arguments.
- **Wait:** what a task is waiting for, and when it gives up.
- **Inbox:** where every input lands first, once, before a turn takes it.
- **Outbox:** every message to the person, once per key.
- **Domain pack:** a group of tools for one domain, with the service they call.
- **Turn note:** the dated `[harness]` message at the start of each turn, with everything that varies.
