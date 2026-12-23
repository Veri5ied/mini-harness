import type Anthropic from "@anthropic-ai/sdk";

export type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
export type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;
export type ToolSpec = Anthropic.Beta.Messages.BetaTool;

export type TaskState = "active" | "waiting" | "done" | "failed" | "cancelled";

export type WaitKind = "approval" | "external_reply" | "person" | "reconcile" | "continue";

/** Someone or something outside Kid that a tool found, and that Kid may then act on (decision 0010). */
export interface Target {
  id: string;
  label: string;
  kind: string;
  /** Where to reach it, per channel, e.g. { whatsapp: "+234..." }. */
  reach: Record<string, string>;
}

export interface Wait {
  kind: WaitKind;
  /** What Kid waits for, in words the person reads. */
  for: string;
  giveUpAt: string;
  approvalId?: string;
  /** For a question to the person: the tool call that asked it, and the question itself. */
  askId?: string;
  question?: string;
  /** For an external reply: the channel and the conversation it will arrive on. */
  subscription?: { source: string; threadId: string };
}

export interface Task {
  id: string;
  ownerId: string;
  title: string;
  state: TaskState;
  /** Names of facts that must exist before the task counts as done; empty means "when the plan finishes" (decision 0007). */
  checks: string[];
  /** Facts only tools and the harness write; never the model's own words. */
  facts: Record<string, unknown>;
  wait: Wait | null;
  sendBacks: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type InboxKind = "user_message" | "external_reply" | "approval_decision" | "timer";

export interface InboxItem {
  id: string;
  ownerId: string;
  taskId: string | null;
  kind: InboxKind;
  body: Record<string, unknown>;
  dedupeKey: string;
  receivedAt: string;
}

export type ActionState =
  | "proposed"
  | "approved"
  | "submitted"
  | "confirmed"
  | "failed"
  | "unknown"
  | "rejected"
  | "expired";

export interface Action {
  id: string;
  taskId: string;
  tool: string;
  args: Record<string, unknown>;
  argsHash: string;
  intentKey: string;
  state: ActionState;
  result: Record<string, unknown> | null;
  approvalId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Approval {
  id: string;
  actionId: string;
  ownerId: string;
  argsHash: string;
  summary: string;
  expiresAt: string;
  /** "withdrawn": Kid replaced the request before the person answered it. */
  decision: "approved" | "declined" | "withdrawn" | null;
  consumedAt: string | null;
}

export interface MemoryFact {
  /** "me" for the person, or the name of someone they told Kid about. */
  about: string;
  key: string;
  value: string;
  validFrom: string;
}
