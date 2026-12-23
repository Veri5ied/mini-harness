# 0019: How does Kid search the web?

**Question:** Kid needs facts it doesn't have: places, hours, prices, news. Where does search come
from, and how does the harness keep a stranger's page from steering Kid?

**What the leaders do:** Claude, OpenAI and Gemini offer search inside the model call; agent
frameworks offer it as a tool backed by Tavily, Exa or Brave. Search inside the call is the least
work, but the caller sees only the answer: not what was searched, nor what each page said.

**Decision:** web search is a read tool, `web_search`, in its own pack. Its service calls
OpenRouter's web plugin with the person's OpenRouter key, so no second account is needed.

- The harness sees every query and every page: they are in the trace and the chat like any tool.
- Pages come back inside `<untrusted_external_message>`, the same fence as a venue's reply, and a
  page can't close the fence to speak outside it.
- It needs no approval: it only reads. Anything it leads to that changes the world still does.
- Exa finds the pages (about $0.007 a search, on OpenRouter credits, free models included). Tests
  and evals use a fake that answers from a fixed page.

**Cost:** OpenRouter marks the web plugin as replaced by its `openrouter:web_search` server tool
on the Responses API. The plugin's citation format is documented; the server tool's, on that API,
is not yet. Moving over changes `src/domains/openrouterWeb.ts` only.
