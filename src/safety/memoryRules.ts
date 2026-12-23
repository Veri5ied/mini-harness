/**
 * What Kid may remember (decision 0020). The model labels each fact; this code decides. A secret is
 * refused by pattern whatever the label says, so a model that misses one still cannot save it.
 */
export type ProposedFact = {
  about: string;
  key: string;
  value: string;
  kind: "fact" | "instruction";
  sensitive: boolean;
  asked: boolean;
};

export type Verdict =
  | { keep: true; about: string; key: string; value: string }
  | { keep: false; refused: "secret" | "instruction" | null; value: string };

const SECRET_WORDS =
  /\b(password|passcode|passphrase|pin|otp|cvv|cvc|one[- ]time (code|password)|verification code|security code|bvn|nin|ssn|account number|routing number|iban|sort code|api key|secret key|private key|seed phrase|recovery phrase|access token|auth token)\b/i;

/** A long run of letters and digits with both in it: a key or a token, not a word. */
const TOKEN = /\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/;

export function looksSecret(text: string): boolean {
  if (SECRET_WORDS.test(text) || TOKEN.test(text)) return true;
  // Card numbers: 13 to 19 digits that pass the Luhn check. A phone number written with + is not one.
  for (const match of text.matchAll(/(\+?)((?:\d[ -]?){12,18}\d)/g)) {
    if (match[1] === "+") continue;
    const digits = match[2]!.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && /^[2-6]/.test(digits) && luhn(digits)) return true;
  }
  // A 10-digit bank account or an 11-digit identity number, named as such nearby.
  return /\b(account|acct|bank|identity|id)\b[^.]{0,20}\b\d{10,11}\b/i.test(text);
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const SELF = /^(me|myself|self|i|owner|the person|user)$/i;

export const aboutOf = (about: string): string => {
  const name = about.trim().replace(/\s+/g, " ").slice(0, 60);
  return !name || SELF.test(name) ? "me" : name;
};

export const keyOf = (key: string): string =>
  key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);

export function vet(fact: ProposedFact): Verdict {
  const value = fact.value.trim().slice(0, 300);
  const key = keyOf(fact.key);
  if (looksSecret(`${fact.key} ${value}`)) return { keep: false, refused: "secret", value };
  // Instructions are not facts: they could later steer Kid, and approvals live in code anyway.
  if (fact.kind === "instruction") return { keep: false, refused: "instruction", value };
  // Sensitive details only when the person asked for them to be kept; otherwise nothing is said.
  if (fact.sensitive && !fact.asked) return { keep: false, refused: null, value };
  if (!key || !value) return { keep: false, refused: null, value };
  return { keep: true, about: aboutOf(fact.about), key, value };
}
