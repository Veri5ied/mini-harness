import type { WebResults, WebService } from "./web";

/**
 * Web search through OpenRouter, with the same key as the model (decision 0019). One request with
 * the web plugin: Exa finds the pages, a model summarises them, and the pages come back as
 * url_citation annotations. Exa costs about $0.007 a search on OpenRouter credits, on free models
 * too.
 *
 * OpenRouter now prefers its openrouter:web_search server tool on the Responses API; only this
 * file changes to move to it.
 */
export class OpenRouterWeb implements WebService {
  constructor(private options: { apiKey: string; model: string; maxResults?: number; fetch?: typeof fetch }) {}

  async search(query: string): Promise<WebResults> {
    const res = await (this.options.fetch ?? fetch)("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${this.options.apiKey}`, "content-type": "application/json", "x-openrouter-title": "mini-harness" },
      body: JSON.stringify({
        model: this.options.model,
        max_tokens: 800,
        plugins: [{ id: "web", engine: "exa", max_results: this.options.maxResults ?? 5 }],
        messages: [{ role: "user", content: `Search the web for: ${query}\nIn a few plain sentences, say what the results show. Say so if they don't answer it.` }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: { code?: number; message?: string };
      choices?: { message?: { content?: string; annotations?: { type: string; url_citation?: { url?: string; title?: string; content?: string } }[] } }[];
    };
    if (!res.ok || data.error) throw new Error(`web search failed: OpenRouter ${data.error?.code ?? res.status}: ${data.error?.message ?? res.statusText}`);
    const message = data.choices?.[0]?.message;
    const seen = new Set<string>();
    const sources = (message?.annotations ?? [])
      .filter((a) => a.type === "url_citation" && a.url_citation?.url)
      .map((a) => ({ title: a.url_citation?.title || a.url_citation?.url || "", url: a.url_citation?.url ?? "", excerpt: a.url_citation?.content ?? "" }))
      .filter((s) => {
        if (seen.has(s.url)) return false;
        seen.add(s.url);
        return true;
      });
    return { summary: message?.content ?? "", sources };
  }
}
