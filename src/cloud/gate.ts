import { DurableObject } from "cloudflare:workers";

/**
 * Sign-up limits (decision 0027). One object for the whole Worker: it counts sign-ups today, in
 * all and per network, so strangers can't use up the free daily quota everyone shares. A network
 * is kept only as a salted hash, and only for the day.
 */
export class Gate extends DurableObject {
  override async fetch(request: Request): Promise<Response> {
    const { network, perDay, perNetwork } = (await request.json()) as { network: string; perDay: number; perNetwork: number };
    const day = new Date().toISOString().slice(0, 10);
    const total = (await this.ctx.storage.get<number>(`day:${day}`)) ?? 0;
    const mine = (await this.ctx.storage.get<number>(`net:${day}:${network}`)) ?? 0;
    if (total >= perDay) return Response.json({ ok: false, reason: "Kid has had all the new sign-ups it can take today. Please try again tomorrow." });
    if (mine >= perNetwork) return Response.json({ ok: false, reason: "Too many sign-ups from this network today. Please try again tomorrow." });
    await this.ctx.storage.put({ [`day:${day}`]: total + 1, [`net:${day}:${network}`]: mine + 1 });
    // Yesterday's counts go when the day turns.
    if (total === 0) {
      const old = [...(await this.ctx.storage.list({ limit: 1000 })).keys()].filter((k) => !k.includes(day));
      if (old.length) await this.ctx.storage.delete(old);
    }
    return Response.json({ ok: true });
  }
}
