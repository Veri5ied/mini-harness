import { lookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { DefiniteFailure } from "../tools/tool";
import { normalUrl, type Page, type PageService } from "./page";

const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 15_000;
const USER_AGENT = "mini-harness/1.0 (personal assistant; +https://github.com/Veri5ied/mini-harness)";

/** Loopback, private, link-local, shared, multicast and reserved ranges, IPv4 and IPv6. */
export function isPrivateAddress(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return isPrivateAddress(mapped[1]!);
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  const v6 = address.toLowerCase();
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith("ff");
}

/**
 * Reads public pages over HTTP (decision 0022). Every address is checked as the connection opens,
 * so a name that resolves to a private address, even on a second lookup, is refused.
 */
export class HttpPageReader implements PageService {
  async read(start: string): Promise<Page> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const res = await this.get(url);
      if (res.status >= 300 && res.status < 400 && res.location) {
        const next = normalUrl(new URL(res.location, url).href);
        if (!next) throw new DefiniteFailure("the page redirected somewhere that isn't a web page");
        url = next;
        continue;
      }
      if (res.status >= 400) throw new DefiniteFailure(`the site answered ${res.status}`);
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)/i.test(res.type)) throw new DefiniteFailure(`that link is ${res.type || "not a page"}, not a page Kid can read`);
      return res.type.startsWith("text/plain") ? { url, title: "", text: res.body.trim(), links: [], contacts: [] } : htmlToPage(res.body, url);
    }
    throw new DefiniteFailure("the page redirected too many times");
  }

  private get(raw: string): Promise<{ status: number; type: string; location?: string; body: string }> {
    const url = new URL(raw);
    if ((url.port && url.port !== "80" && url.port !== "443") || url.username || url.password) {
      return Promise.reject(new DefiniteFailure("only public pages on the usual ports can be read"));
    }
    if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local") || url.hostname.endsWith(".internal")) {
      return Promise.reject(new DefiniteFailure("only public pages can be read"));
    }
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(literal) && isPrivateAddress(literal)) return Promise.reject(new DefiniteFailure("only public pages can be read"));

    return new Promise((resolve, reject) => {
      const send = url.protocol === "https:" ? httpsRequest : httpRequest;
      const req = send(
        url,
        {
          method: "GET",
          headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain;q=0.9", "accept-encoding": "gzip, deflate, br" },
          timeout: TIMEOUT_MS,
          // The check sits in the lookup the socket itself uses, so it can't be raced.
          lookup(hostname, options, callback) {
            lookup(hostname, { ...options, all: true }, (error, addresses) => {
              if (error) return callback(error, "", 4);
              const list = addresses as unknown as { address: string; family: number }[];
              if (!list.length || list.some((a) => isPrivateAddress(a.address))) return callback(new DefiniteFailure("only public pages can be read"), "", 4);
              if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
              callback(null, list[0]!.address, list[0]!.family);
            });
          },
        },
        (res) => this.collect(res, resolve, reject),
      );
      req.on("timeout", () => req.destroy(new Error("the page took too long to answer")));
      req.on("error", reject);
      req.end();
    });
  }

  private collect(res: IncomingMessage, resolve: (v: { status: number; type: string; location?: string; body: string }) => void, reject: (e: Error) => void) {
    const status = res.statusCode ?? 0;
    const type = String(res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    const location = res.headers.location;
    if (status >= 300 && status < 400) {
      res.resume();
      return resolve({ status, type, ...(location ? { location } : {}), body: "" });
    }
    const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
    const stream = encoding === "gzip" ? res.pipe(createGunzip()) : encoding === "deflate" ? res.pipe(createInflate()) : encoding === "br" ? res.pipe(createBrotliDecompress()) : res;
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        res.destroy();
        stream.destroy();
        resolve({ status, type, body: Buffer.concat(chunks).toString("utf8") });
        return;
      }
      chunks.push(chunk);
    });
    stream.on("end", () => resolve({ status, type, body: Buffer.concat(chunks).toString("utf8") }));
    stream.on("error", reject);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", hellip: "…", copy: "©", naira: "₦" };
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[e.toLowerCase()] ?? whole;
  });

/** The readable text of an HTML page, its links and its contacts. Scripts and styles are dropped. */
export function htmlToPage(html: string, base: string): Page {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1>/gi, " ");
  const links: Page["links"] = [];
  const contacts = new Set<string>();
  const seen = new Set<string>();
  for (const m of body.matchAll(/<a\b[^>]*?href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode((m[2] ?? m[3] ?? m[4] ?? "").trim());
    const text = decode(m[5]!.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 100);
    if (/^tel:/i.test(href)) contacts.add(`phone ${decodeURIComponent(href.slice(4)).trim()}`);
    else if (/^mailto:/i.test(href)) contacts.add(`email ${decodeURIComponent(href.slice(7).split("?")[0]!).trim()}`);
    else {
      let url: string | undefined;
      try {
        url = normalUrl(new URL(href, base).href);
      } catch {
        url = undefined;
      }
      if (url && !seen.has(url) && url !== normalUrl(base)) {
        seen.add(url);
        links.push({ url, text });
      }
    }
  }
  const text = decode(
    body
      .replace(/<(br|hr)\b[^>]*>/gi, "\n")
      .replace(/<\/(p|div|section|article|li|tr|h[1-6]|header|footer|table|ul|ol)>/gi, "\n")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
  return { url: base, title, text, links, contacts: [...contacts] };
}
