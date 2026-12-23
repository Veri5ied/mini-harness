# 0028 Where the person is, and how replies look

**Question:** How does Kid know where "near me" is without asking every time, and without keeping
more about the person than it needs?

**Decision:**
- **Asked once, when Kid opens.** The page asks the browser for the location and rounds it to two
  decimals (about 1 km) before sending it, so the server never learns a front door. Saying no
  changes nothing else.
- **Named, then used.** The harness names the area once with OpenStreetMap ("Elekahia,
  Port Harcourt"), naming it again only when the person has moved. Each turn note says the area and
  the coordinates to pass. Weather, nearby and driving take `"lat,lon"` as a place. Kid says the
  area to the person, never the numbers.
- **Not memory.** The location is kept as where they are now, never as a remembered fact. Locally
  it is held in memory only; on Cloudflare it sits in the person's own Durable Object.

**Replies render as markdown**: bold, lists, tables, code and links. The page builds DOM nodes and
never sets HTML, so a reply can't run code; links open only http and https, in a new tab.
