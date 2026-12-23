/**
 * A person's own OpenRouter key, sealed before it is stored (decision 0026). AES-GCM with a key
 * derived from KEY_SECRET, which lives only in the Worker's secrets: a copy of a person's
 * database alone doesn't give up their key.
 */
const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function keyFor(secret: string, person: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("KEY_SECRET must be at least 32 characters");
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(`kid-vault:${person}:${secret}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(secret: string, person: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await keyFor(secret, person), enc.encode(value)));
  return `${b64(iv)}.${b64(sealed)}`;
}

/** The value, or undefined if it was sealed for someone else or with another secret. */
export async function open(secret: string, person: string, sealed: string): Promise<string | undefined> {
  const [iv, data] = sealed.split(".");
  if (!iv || !data) return undefined;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await keyFor(secret, person), unb64(data));
    return new TextDecoder().decode(plain);
  } catch {
    return undefined;
  }
}
