/**
 * Invite links (decision 0025). A person's id, signed with INVITE_SECRET: no table of users and
 * nothing to leak, and only someone who holds the secret can make one. Web Crypto, so the same
 * code runs on Cloudflare and in Node.
 */
const PERSON = /^[a-z0-9][a-z0-9-]{0,39}$/;

const b64url = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sign(secret: string, person: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`kid-invite:${person}`)));
}

export async function inviteToken(secret: string, person: string): Promise<string> {
  if (secret.length < 32) throw new Error("INVITE_SECRET must be at least 32 characters");
  if (!PERSON.test(person)) throw new Error("a person's id is lowercase letters, digits and dashes, up to 40");
  return `${person}.${await sign(secret, person)}`;
}

/** The person a token names, or undefined if it is forged, malformed or revoked. */
export async function personOf(secret: string, token: string, revoked: string[] = []): Promise<string | undefined> {
  const dot = token.lastIndexOf(".");
  const person = token.slice(0, dot);
  if (dot < 1 || !PERSON.test(person) || revoked.includes(person) || secret.length < 32) return undefined;
  const expected = await sign(secret, person);
  const given = token.slice(dot + 1);
  if (given.length !== expected.length) return undefined;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0 ? person : undefined;
}
