import { describe, expect, it } from "vitest";
import { inviteToken, personOf } from "../src/cloud/invite";
import { open, seal } from "../src/cloud/vault";

const SECRET = "a-test-secret-that-is-at-least-32-chars";

describe("a person's own key, sealed (decision 0026)", () => {
  it("opens only for the same person and secret, and never stores the key as it is", async () => {
    const sealed = await seal(SECRET, "ada", "sk-or-v1-example");
    expect(sealed).not.toContain("sk-or");
    expect(await open(SECRET, "ada", sealed)).toBe("sk-or-v1-example");
    expect(await open(SECRET, "ben", sealed)).toBeUndefined();
    expect(await open(`${SECRET}-other`, "ada", sealed)).toBeUndefined();
    expect(await seal(SECRET, "ada", "sk-or-v1-example")).not.toBe(sealed);
  });
});

describe("invite links (decision 0025)", () => {
  it("name their person, and a changed name or signature is refused", async () => {
    const token = await inviteToken(SECRET, "ada");
    expect(await personOf(SECRET, token)).toBe("ada");
    expect(await personOf(SECRET, token.replace("ada.", "ben."))).toBeUndefined();
    expect(await personOf(SECRET, `${token.slice(0, -2)}xx`)).toBeUndefined();
    expect(await personOf(SECRET, token, ["ada"])).toBeUndefined();
  });
});
