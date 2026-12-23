# 0027 Anyone can start their own Kid

**Question:** How do people join without an invite, and without email, passwords or a cost to us?

**Decision:**
- **One tap.** The front page has a "Start my Kid" button. It makes a random person id and gives
  that person a signed link, the same kind as an invite (decision 0025). The link is the account:
  the welcome page shows it once, to keep safe and open on another device. There is no email and
  no password. Invite links still work beside it.
- **The free quota is shared, so it is guarded:**
  - `SIGNUPS_PER_DAY` (200) caps new people a day in all.
  - `SIGNUPS_PER_NETWORK` (5) caps new people a day from one network. A `Gate` Durable Object
    counts them, keeping each network only as a salted hash and only for the day.
  - `REQUESTS_PER_PERSON` (8,000) caps each person's requests a day. It is counted in memory and
    saved every 50 requests, so counting costs few database writes.
- **Model costs are each person's own** (decision 0026).
- `OPEN_SIGNUP = "off"` returns Kid to invites only.

**Not built yet:** a way to get an account back after its link is lost. Sign in with Google would
give that.
