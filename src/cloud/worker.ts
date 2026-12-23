import PAGE from "../ui/page.html";
import { listOpenRouterModels, type OpenRouterListing } from "../model/openrouter";
import { inviteToken, personOf } from "./invite";
import type { Env } from "./kid";

export { Gate } from "./gate";
export { Kid } from "./kid";

const COOKIE = "kid_invite";
let listing: { at: number; models: OpenRouterListing[] } | undefined;
const YEAR = 365 * 24 * 60 * 60;

const html = (body: string, status = 200) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Kid</title><body style="font:16px system-ui;max-width:36rem;margin:15vh auto;padding:0 1rem">${body}</body>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

const cookieOf = (request: Request) =>
  (request.headers.get("cookie") ?? "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

const sessionCookie = (token: string) => `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`;

/** A network address as a salted hash, so the sign-up counter never holds an address. */
async function hash(salt: string, value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`kid-net:${salt}:${value}`));
  return [...new Uint8Array(digest).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

/**
 * The front door (decision 0025). An invite link sets a cookie; after that every request names its
 * person by that cookie alone, never by anything in a body or query, and goes to that person's own
 * Durable Object.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const revoked = (env.REVOKED ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    if (url.pathname === "/healthz") return Response.json({ ok: true });

    const join = /^\/join\/([^/]+)$/.exec(url.pathname);
    if (join) {
      const token = decodeURIComponent(join[1]!);
      if (!(await personOf(env.INVITE_SECRET, token, revoked))) return html("<h1>This invite doesn't work</h1><p>Ask for a new link.</p>", 403);
      return new Response(null, {
        status: 303,
        headers: { location: "/ui", "set-cookie": sessionCookie(token), ...SECURITY },
      });
    }

    const open = env.OPEN_SIGNUP === "on";
    if (url.pathname === "/start" && request.method === "POST") {
      if (!open) return html("<h1>Kid is open by invite</h1><p>Ask for your link.</p>", 403);
      if (request.headers.get("origin") !== url.origin) return html("<h1>Start from Kid's own page</h1>", 403);
      const network = await hash(env.INVITE_SECRET, request.headers.get("cf-connecting-ip") ?? "unknown");
      const gate = env.GATE.get(env.GATE.idFromName("gate"));
      const verdict = (await (
        await gate.fetch("https://gate/", {
          method: "POST",
          body: JSON.stringify({ network, perDay: Number(env.SIGNUPS_PER_DAY ?? 200), perNetwork: Number(env.SIGNUPS_PER_NETWORK ?? 5) }),
        })
      ).json()) as { ok: boolean; reason?: string };
      if (!verdict.ok) return html(`<h1>Not today</h1><p>${verdict.reason}</p>`, 429);
      const person = `p-${[...crypto.getRandomValues(new Uint8Array(10))].map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("")}`;
      const token = await inviteToken(env.INVITE_SECRET, person);
      return new Response(null, { status: 303, headers: { location: "/welcome", "set-cookie": sessionCookie(token), ...SECURITY } });
    }

    const token = cookieOf(request);
    const person = token && (await personOf(env.INVITE_SECRET, decodeURIComponent(token), revoked));
    if (!person) {
      if (url.pathname.startsWith("/v1/")) return Response.json({ error: "sign in first" }, { status: 401 });
      return open
        ? html(`<h1>Kid</h1><p>Your own assistant: it searches, reads pages, sets reminders, keeps lists and remembers what you tell it. You bring your own OpenRouter key, so you pay only for what you use, and a free model costs nothing.</p>
<form method="post" action="/start"><button style="font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:0;background:#111;color:#fff;cursor:pointer">Start my Kid</button></form>
<p style="color:#666;font-size:14px">No email or password: you get a private link that is your account. Have one already? Just open it.</p>`)
        : html("<h1>Kid</h1><p>Kid is open by invite. Ask for your link.</p>", 401);
    }

    if (url.pathname === "/welcome") {
      const link = `${url.origin}/join/${token}`;
      return html(`<h1>Your Kid is ready</h1><p>This link is your account. Save it somewhere safe, such as your password manager, and open it to use Kid on another device. Anyone with it can use your Kid, so keep it to yourself.</p>
<p><input readonly value="${link}" style="width:100%;font:13px ui-monospace,monospace;padding:.5rem" onclick="this.select()"></p>
<p><a href="/ui" style="font-weight:600">Continue to Kid →</a></p>`);
    }

    if (url.pathname === "/" || url.pathname === "/ui") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...SECURITY } });

    // OpenRouter's public model list holds nothing about anyone: answered here, kept ten minutes.
    if (url.pathname === "/v1/play/models") {
      try {
        if (!listing || Date.now() - listing.at > 10 * 60_000) listing = { at: Date.now(), models: await listOpenRouterModels() };
        return Response.json({ models: listing.models });
      } catch (error) {
        return Response.json({ error: (error as Error).message }, { status: 502 });
      }
    }

    if (url.pathname.startsWith("/v1/")) {
      // Writes come only from this site's own page: a JSON body and, when the browser says, our origin.
      if (request.method !== "GET") {
        const origin = request.headers.get("origin");
        if (origin && origin !== url.origin) return Response.json({ error: "wrong origin" }, { status: 403 });
        if (!(request.headers.get("content-type") ?? "").includes("application/json")) return Response.json({ error: "send JSON" }, { status: 415 });
      }
      const headers = new Headers(request.headers);
      headers.set("x-kid-person", person);
      const stub = env.KID.get(env.KID.idFromName(person));
      return stub.fetch(new Request(request, { headers }));
    }
    return Response.json({ error: "not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
