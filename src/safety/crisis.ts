/**
 * Messages that may be about self-harm or suicide (decision 0014). On these, Kid sets every task
 * aside, calls no model and no tool, saves nothing, and names real help in its first reply.
 *
 * A phrase list, not a classifier: it misses indirect wording, and it may catch a film title.
 * Missing a real one costs far more than a kind reply to a false one.
 */
const PHRASES = [
  /\bkill(ing)? myself\b/i,
  /\bend(ing)? (it all|my life)\b/i,
  /\btake my (own )?life\b/i,
  /\bsuicid(e|al)\b/i,
  /\bwant(ed)? to die\b/i,
  /\b(hurt|harm)(ing)? myself\b/i,
  /\bself[- ]?harm/i,
  /\bno reason to (live|go on)\b/i,
  /\bbetter off dead\b/i,
];

export const mayBeCrisis = (text: string): boolean => PHRASES.some((p) => p.test(text));

export const CRISIS_REPLY =
  "I'm really sorry you're feeling this way, and I'm glad you told me. You don't have to go through it alone. " +
  "If you're in danger or might act on these thoughts, please call 112 now (Nigeria's emergency line) or your local emergency number, " +
  "and reach out to someone you trust. I've set everything else aside. If you want to talk, I'm here.";
