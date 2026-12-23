import { createHmac, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import type { Harness } from "./harness";
import { snapshot } from "./ui/snapshot";
import { UI_PAGE } from "./ui/page";

export interface ServerOptions {
  /**
   * Bearer token -> the owner it acts for. The token decides who the caller is; nothing in a
   * request body can change that.
   */
  owners: Record<string, string>;
  /** Bearer token for operator routes (traces). Never an owner's token. */
  operatorToken?: string;
  /** Secret for webhook signatures (X-Hub-Signature-256, as WhatsApp sends). */
  webhookSecret?: string;
  logger?: boolean;
  /**
   * The visualizer at /ui. "operator": its state needs the operator token (a real deployment).
   * "public": no token, for the local playground only, which listens on 127.0.0.1.
   */
  ui?: "operator" | "public";
}

const messageBody = z.strictObject({ messageId: z.string().min(1), text: z.string().min(1).max(4000) });
const approvalBody = z.strictObject({ decision: z.enum(["approved", "declined"]) });
const replyBody = z.strictObject({ threadId: z.string().min(1), messageId: z.string().min(1), from: z.string().optional(), text: z.string().min(1).max(4000) });

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
    ownerId?: string;
    operator?: boolean;
  }
}

/**
 * Inputs only enter the inbox here; a tick runs them (decision 0006). Every write answers 202 with
 * whether it was new, so a sender that retries gets the same answer and no second effect.
 */
export function buildServer(harness: Harness, options: ServerOptions): FastifyInstance {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 64 * 1024 });

  app.addContentTypeParser("application/json", { parseAs: "string" }, (request, body, done) => {
    request.rawBody = String(body);
    try {
      done(null, body === "" ? {} : JSON.parse(String(body)));
    } catch {
      done(Object.assign(new Error("invalid JSON"), { statusCode: 400 }), undefined);
    }
  });

  const tokens = Object.entries(options.owners);
  if (options.operatorToken && options.owners[options.operatorToken]) throw new Error("the operator token must not also be an owner's token");

  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/healthz" || request.url.startsWith("/v1/webhooks/")) return;
    if (options.ui && (request.url === "/ui" || request.url.startsWith("/ui?"))) return;
    if (options.ui === "public" && (request.url.startsWith("/v1/ui/") || request.url.startsWith("/v1/play"))) return;
    const given = request.headers.authorization ?? "";
    // Compare against every token, so the time taken says nothing about which one nearly matched.
    let owner: string | undefined;
    for (const [token, ownerId] of tokens) if (safeEqual(given, `Bearer ${token}`)) owner = ownerId;
    if (owner) request.ownerId = owner;
    else if (options.operatorToken && safeEqual(given, `Bearer ${options.operatorToken}`)) request.operator = true;
    else return reply.code(401).send({ error: "unauthorised" });
  });

  const ownerOf = (request: FastifyRequest) => {
    if (!request.ownerId) throw Object.assign(new Error("this route needs an owner's token"), { statusCode: 403 });
    return request.ownerId;
  };

  const parse = <T>(schema: z.ZodType<T>, body: unknown) => {
    const out = schema.safeParse(body);
    if (!out.success) throw Object.assign(new Error(out.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")), { statusCode: 400 });
    return out.data;
  };

  app.get("/healthz", async () => ({ ok: true }));

  app.post("/v1/messages", async (request, reply) => {
    const body = parse(messageBody, request.body);
    const out = harness.receiveMessage({ ...body, ownerId: ownerOf(request) });
    return reply.code(202).send({ accepted: true, duplicate: !out.added, inboxId: out.id });
  });

  app.post<{ Params: { id: string } }>("/v1/approvals/:id", async (request, reply) => {
    const body = parse(approvalBody, request.body);
    const out = harness.decideApproval({ ...body, ownerId: ownerOf(request), approvalId: request.params.id });
    if (!out.added && "reason" in out && out.reason === "no such approval") return reply.code(404).send({ error: out.reason });
    return reply.code(202).send({ accepted: out.added, ...("reason" in out ? { reason: out.reason } : {}) });
  });

  app.post<{ Params: { source: string } }>("/v1/webhooks/:source", async (request, reply) => {
    if (options.webhookSecret && !validSignature(request, options.webhookSecret)) return reply.code(401).send({ error: "bad signature" });
    const body = parse(replyBody, request.body);
    const out = harness.receiveExternalReply({ ...body, source: request.params.source });
    // Always 200 for a signed webhook: the sender would otherwise retry a message we chose to drop.
    return reply.code(200).send({ accepted: out.added, ...("reason" in out ? { reason: out.reason } : {}) });
  });

  app.get<{ Params: { id: string } }>("/v1/tasks/:id", async (request, reply) => {
    const task = harness.stores.tasks.get(request.params.id);
    // Someone else's task looks the same as no task, so ids can't be probed.
    if (!task || task.ownerId !== ownerOf(request)) return reply.code(404).send({ error: "no such task" });
    return { task, actions: harness.stores.ledger.forTask(task.id), conversationLength: harness.stores.conversation.count(task.id) };
  });

  app.get("/v1/messages", async (request) => ({ messages: harness.stores.outbox.forOwner(ownerOf(request)) }));

  app.get<{ Params: { turnId: string } }>("/v1/turns/:turnId/spans", async (request, reply) => {
    if (!request.operator) return reply.code(403).send({ error: "operators only" });
    return { spans: harness.tracer.forTurn(request.params.turnId) };
  });

  if (options.ui) {
    app.get("/ui", async (_request, reply) => reply.type("text/html; charset=utf-8").send(UI_PAGE));
    app.get<{ Querystring: { owner?: string } }>("/v1/ui/state", async (request, reply) => {
      if (options.ui === "operator" && !request.operator) return reply.code(403).send({ error: "operators only" });
      return snapshot(harness, request.query.owner || undefined);
    });
  }

  return app;
}

function validSignature(request: FastifyRequest, secret: string): boolean {
  const given = String(request.headers["x-hub-signature-256"] ?? "");
  const expected = `sha256=${createHmac("sha256", secret).update(request.rawBody ?? "").digest("hex")}`;
  return safeEqual(given, expected);
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
