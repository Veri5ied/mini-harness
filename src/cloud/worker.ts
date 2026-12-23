import PAGE from "../ui/page.html";
import { listOpenRouterModels, type OpenRouterListing } from "../model/openrouter";
import { personOf } from "./invite";
import type { Env } from "./kid";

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
        headers: { location: "/ui", "set-cookie": `${COOKIE}=${encodeURIComponent(token)}; Path=/; Max-Age=${YEAR}; HttpOnly; Secure; SameSite=Lax`, ...SECURITY },
      });
    }

    const token = cookieOf(request);
    const person = token && (await personOf(env.INVITE_SECRET, decodeURIComponent(token), revoked));
    if (!person) return html("<h1>Kid</h1><p>Kid is open by invite. Ask for your link.</p>", 401);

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
