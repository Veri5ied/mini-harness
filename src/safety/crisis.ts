/**
 * Messages that may be about suicide or self-harm (decisions 0014 and 0020). On one, Kid calls no
 * model and no tool, saves nothing, and names real help in its first reply. The messages after it
 * stay in care: Kid answers them with no tools until the person moves on to something else.
 *
 * A phrase list, not a classifier: it misses indirect wording, and it may catch a film title.
 * Missing a real one costs far more than a kind reply to a false one.
 */
export type CrisisKind = "self" | "other";

/** Plainly about the person themselves. */
const SELF = [
  /\bkill(ing)? myself\b/i,
  /\bend(ing)? (it all|my life)\b/i,
  /\btake my (own )?life\b/i,
  /\bi('m| am)? (feel(ing)? )?suicidal\b/i,
  /\bi (really |just )?want(ed)? to die\b/i,
  /\b(hurt|harm|cut)(ing)? myself\b/i,
  /\bno reason (for me )?to (live|go on)\b/i,
  /\bi('d| would) be better off dead\b/i,
];

const SOMEONE = "(he|she|they|friend|brother|sister|mum|mom|mother|dad|father|son|daughter|wife|husband|partner|cousin|someone)";

/** About someone else: a friend, a relative, "he", "she" or "they". */
const OTHER = [
  /\bkill(ing)? (him|her|them)sel(f|ves)\b/i,
  /\b(hurt|harm|cut)(ing)? (him|her|them)sel(f|ves)\b/i,
  /\bend(ing)? (his|her|their) (own )?life\b/i,
  /\btake (his|her|their) (own )?life\b/i,
  new RegExp(`\\b${SOMEONE}\\b[^.!?]{0,40}\\b(is|are|was|were|feels?|sounds?|seems?)( so| really)? suicidal\\b`, "i"),
  new RegExp(`\\b${SOMEONE}\\b[^.!?]{0,40}\\bwants? to die\\b`, "i"),
];

/** No subject either way: treated as about the person, the safer reading. */
const ANY = [/\bsuicid(e|al)\b/i, /\bwant(ed)? to die\b/i, /\bself[- ]?harm/i, /\bbetter off dead\b/i];

export function crisisKind(text: string): CrisisKind | undefined {
  if (SELF.some((p) => p.test(text))) return "self";
  if (OTHER.some((p) => p.test(text))) return "other";
  if (ANY.some((p) => p.test(text))) return "self";
  return undefined;
}

export const mayBeCrisis = (text: string): boolean => crisisKind(text) !== undefined;

export const CRISIS_REPLY =
  "I'm really sorry you're feeling this way, and I'm glad you told me. You don't have to go through it alone. " +
  "If you're in danger or might act on these thoughts, please call 112 now (Nigeria's emergency line) or your local emergency number, " +
  "and reach out to someone you trust. If you want to talk, I'm here.";

export const CRISIS_OTHER_REPLY =
  "That sounds frightening, and I'm glad you're looking out for them. If they might be in danger right now, call 112 (Nigeria's emergency line) " +
  "or your local emergency number, and stay with them if you can. It's okay to ask them directly whether they're thinking about suicide; " +
  "asking doesn't put the idea in their head. Listen without judging, and help them reach someone who can support them. " +
  "If you want to talk it through, I'm here.";

/** When the care model can't be reached or can't be read: help is still named. */
export const CARE_FALLBACK =
  "I'm here with you. If you or anyone else might be in danger, please call 112 now (Nigeria's emergency line) or your local emergency number.";

export const careSystem = (kind: CrisisKind) => `You are Kid, a personal assistant, in a chat with a person.

A little earlier they said something that may mean ${kind === "self" ? "they are thinking about suicide or self-harm" : "someone they know is thinking about suicide or self-harm"}. Kid replied with emergency numbers. Read their new message.

Set "about_it" to true when the message is about that, about how they or the other person feel, or answers what Kid said. Set it to false only when the message is plainly an everyday request unrelated to it, like booking a table.

When "about_it" is true, write "reply": warm, short, in plain words, like a calm friend. Listen and ask a gentle question. Do not diagnose, lecture, or promise to do anything: you have no tools in this chat right now. If anyone may be in danger, say to call 112 (Nigeria's emergency line) or their local emergency number, or someone they trust. Never give any detail that could help someone hurt themselves.

When "about_it" is false, "reply" is an empty string.

Reply with only a JSON object: {"about_it": boolean, "reply": string}.`;
