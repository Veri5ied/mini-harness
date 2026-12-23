import { decode } from "../domains/htmlText";
import { normalUrl, type Page, type PageService } from "../domains/page";
import { DefiniteFailure } from "../tools/tool";

const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 4;
const USER_AGENT = "mini-harness/1.0 (personal assistant; +https://github.com/Veri5ied/mini-harness)";

/** IP literals Kid must never open: loopback, private, link-local, shared, reserved, IPv4 and IPv6. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
  }
  if (h.includes(":")) return h === "::" || h === "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h) || h.startsWith("ff") || h.startsWith("::ffff:");
  return false;
}

function allowed(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new DefiniteFailure(`only web pages can be read, not ${url.protocol} links`);
  if (url.username || url.password) throw new DefiniteFailure("links with a user name or password aren't opened");
  if (url.port && url.port !== "80" && url.port !== "443") throw new DefiniteFailure("only the usual web ports are opened");
  if (isPrivateHost(url.hostname)) throw new DefiniteFailure("that address is private and isn't opened");
}

const BLOCKS = "p,div,section,article,li,tr,h1,h2,h3,h4,h5,h6,header,footer,table,ul,ol,br,hr";
const HIDDEN = "script,style,noscript,svg,template,iframe,head";

/**
 * Reads public pages on Cloudflare (decision 0025). Workers reach only the public internet, so a
 * name that resolves to a private address goes nowhere; IP literals and local names are refused
 * here too, at every redirect. The HTML is read by HTMLRewriter, Cloudflare's streaming parser in
 * native code, which keeps a big page inside a Worker's CPU limit.
 */
export class FetchPageReader implements PageService {
  async read(start: string): Promise<Page> {
    let url = new URL(start);
    for (let hop = 0; ; hop++) {
      allowed(url);
      const res = await fetch(url.href, {
        redirect: "manual",
        headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain;q=0.9" },
        signal: AbortSignal.timeout(15_000),
      });
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        if (hop >= MAX_REDIRECTS) throw new DefiniteFailure("the page redirects too many times");
        url = new URL(location, url);
        continue;
      }
      if (!res.ok) throw new DefiniteFailure(`the page answered ${res.status}`);
      if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) throw new DefiniteFailure("the page is too big to read");
      const type = (res.headers.get("content-type") ?? "").toLowerCase();
      const capped = new Response(cap(res.body), { headers: res.headers });
      if (type.includes("text/plain")) return { url: url.href, title: "", text: (await capped.text()).trim(), links: [], contacts: [] };
      if (!type.includes("text/html") && !type.includes("application/xhtml")) throw new DefiniteFailure(`that isn't a web page (${type || "no type"})`);
      return extract(capped, url.href);
    }
  }
}

function cap(body: ReadableStream<Uint8Array> | null): ReadableStream<Uint8Array> | null {
  if (!body) return null;
  let seen = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > MAX_BYTES) controller.error(new DefiniteFailure("the page is too big to read"));
        else controller.enqueue(chunk);
      },
    }),
  );
}

async function extract(res: Response, base: string): Promise<Page> {
  let hidden = 0;
  let inTitle = false;
  let title = "";
  const text: string[] = [];
  const links: Page["links"] = [];
  const contacts = new Set<string>();
  const seen = new Set<string>([normalUrl(base) ?? base]);
  let link: { href: string; text: string } | undefined;
  const rewriter = new HTMLRewriter()
    .on("head > title", {
      element(e) {
        inTitle = true;
        e.onEndTag(() => {
          inTitle = false;
        });
      },
    })
    .on(HIDDEN, {
      element(e) {
        hidden++;
        e.onEndTag(() => {
          hidden--;
        });
      },
    })
    .on(BLOCKS, {
      element(e) {
        text.push(e.tagName === "li" ? "\n- " : "\n");
      },
    })
    .on("a[href]", {
      element(e) {
        const current = { href: decode(e.getAttribute("href") ?? "").trim(), text: "" };
        link = current;
        e.onEndTag(() => {
          link = undefined;
          const label = decode(current.text).replace(/\s+/g, " ").trim().slice(0, 100);
          if (/^tel:/i.test(current.href)) contacts.add(`phone ${safeDecode(current.href.slice(4)).trim()}`);
          else if (/^mailto:/i.test(current.href)) contacts.add(`email ${safeDecode(current.href.slice(7).split("?")[0]!).trim()}`);
          else {
            let url: string | undefined;
            try {
              url = normalUrl(new URL(current.href, base).href);
            } catch {}
            if (url && !seen.has(url)) {
              seen.add(url);
              links.push({ url, text: label });
            }
          }
        });
      },
    })
    .onDocument({
      text(chunk) {
        if (inTitle && title.length < 300) title += chunk.text;
        if (hidden > 0) return;
        if (link) link.text += chunk.text;
        text.push(chunk.text);
      },
    });
  await rewriter.transform(res).arrayBuffer();
  const body = decode(text.join(" "))
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
  return { url: base, title: decode(title).replace(/\s+/g, " ").trim(), text: body, links, contacts: [...contacts] };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
