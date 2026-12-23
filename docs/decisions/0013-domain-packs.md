# 0013 The core knows no domain; each domain is a pack of tools

**Question:** Kid books tables, messages people, manages calendars and much more. How do we add a
domain without touching the turn runner, the ledger or the exit rules?

**Options:** a harness per domain; domain rules in the prompts; domains as plug-ins.

**What the leaders do:** one agent with many tools, each tool with a clear description, few and
well-grouped, prefixed by service (Anthropic's tool-writing advice). Policy lives in code around
the tools, not in the prompt.

**Decision:** a **domain pack** is a list of tools plus the service they call. Everything the core
needs to treat a tool safely is declared on the tool itself:

| Field | Used by |
|---|---|
| `kind`: read or write | the ledger (0004) |
| `approval`: never or always | approvals (0005) |
| `external`: others can see it | the one-more-try rule (0007) |
| `produces`: facts it can put on a task | triage's success checks (0007) |
| `describe()`: the exact action in words | the approval message (0005) |
| `guard()`: inputs the code refuses | prompt-injection defence (0010) |
| `check()`: did a call with this key happen? | reconciliation (0004) |
| `targets` in its result | who Kid may act on next (0010) |
| `wait` in its result | waiting for an outside reply (0006) |

Packs in this repo: `memory`, `messaging`, `dining`, `calendar`. The prompts, the turn steps and the
stores never name a domain. Adding one is a new file in `src/domains` and one line in
`src/domains/index.ts`.

**Cost:** a tool that changes something must also be able to say whether it happened (`check()`).
That is the price of never doing an action twice.
