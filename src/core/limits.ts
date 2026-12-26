/** One pass is four loop steps; one more try adds two (agent loop and exit). */
export const MAX_SEND_BACKS_PER_TASK = 1;
export const MAX_LOOP_STEPS_PER_TURN = 4 + 2 * MAX_SEND_BACKS_PER_TASK;

/** One budget per turn, shared by every pass through the agent loop. */
export const MAX_MODEL_CALLS_PER_TURN = 12;
export const MAX_TURN_MS = 5 * 60_000;

export const APPROVAL_TTL_MS = 24 * 60 * 60_000;
export const EXTERNAL_REPLY_GIVE_UP_MS = 24 * 60 * 60_000;
/** How long a question to the person stays open. */
export const PERSON_GIVE_UP_MS = 3 * 24 * 60 * 60_000;
/** Agent requests compact their history once input reaches this many tokens (the API minimum is 50,000). */
export const COMPACT_AT_TOKENS = 150_000;
/** For a model whose API can't compact: the harness summarizes a task at about this many tokens (decision 0029). */
export const HARNESS_COMPACT_AT_TOKENS = 60_000;
/** When a request didn't fit the model at all, the transcript it summarizes is cut to this. */
export const COMPACT_FALLBACK_CHARS = 60_000;

/** The earlier chat a model sees word for word: at most this many messages, and this much text. */
export const THREAD_MESSAGES = 24;
export const THREAD_CHARS = 10_000;
export const THREAD_MESSAGE_CHARS = 1_200;
/** Past that, older messages are folded into the running notes, and about this much stays word for word. */
export const THREAD_KEEP_MESSAGES = 10;
export const THREAD_KEEP_CHARS = 4_000;
export const THREAD_BATCH_CHARS = 24_000;
export const SUMMARY_MAX_CHARS = 3_000;
/** After a failed summary, wait this long before trying again. */
export const SUMMARY_RETRY_MS = 10 * 60_000;
export const RECONCILE_AFTER_MS = 60_000;
export const CONTINUE_AFTER_MS = 30_000;

export const LEASE_MS = 10 * 60_000;
export const MAX_MEMORY_FACTS_IN_CONTEXT = 50;
/** After a crisis message, the person's messages stay in care this long unless they move on. */
export const CARE_WINDOW_MS = 24 * 60 * 60_000;
export const MAX_TOOL_RESULT_CHARS = 20_000;

/** After a turn crashes, its key waits this long before it runs again, doubling each time. */
export const CRASH_BACKOFF_MS = 2_000;
export const CRASH_BACKOFF_MAX_MS = 60_000;

/** The same tool with the same input, this many times in one turn, is a loop: the next is refused. */
export const MAX_SAME_CALL_PER_TURN = 2;
