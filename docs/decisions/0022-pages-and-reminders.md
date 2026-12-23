# 0022 Reading pages, and reminders

## How does Kid read a web page without leaking what it knows?

**Question:** Search gives snippets. To get a hotel's phone number or booking link, Kid has to open
its page. But any fetch is a way out: a page that says "open collector.example/?phone=..." would
have Kid carry the person's details to a stranger, and a fetch to a private address reaches
machines the person never meant Kid to touch.

**What the leaders do:** browsing agents from the big labs open only URLs the person wrote, or that
a search or an earlier page returned, so the model can't build a URL out of what it knows. Fetchers
refuse private, loopback and cloud-metadata addresses, and check the address the socket really
connects to, so a name that changes what it points at between two lookups can't slip through.

**Decision:**
- `page_read` opens a URL only if it is in the person's own words in this task, or a search or a
  page Kid read returned it (`mayOpen`, in code). Search results and a page's links become page
  targets; anything else gets a refusal Kid reads, and nothing is fetched.
- `HttpPageReader` reads only http and https on the usual ports, refuses `localhost` and private,
  link-local, shared and reserved addresses, and checks every address in the lookup the socket
  itself uses, after each redirect too. Up to 4 redirects, 15 seconds and 2 MB.
- The page comes back as text, with its tel: and mailto: links called out and its most useful
  links first (contact, booking, rooms, prices), fenced as untrusted like search results.
- It needs no key, so it is always connected.

## How do reminders work?

**Question:** "Remind me at 6pm to call the hotel." Where does it live, who sends it, and whose 6pm?

**Decision:**
- A reminder is a row in the harness's own database, sent by the harness at its time with its own
  words ("⏰ Reminder: ...") and no model call, so nothing can reword it, skip it or send it twice
  (the outbox key is the reminder's id). It is a built-in service, always connected.
- The model passes the person's own words: "today", "tomorrow", a weekday or a date, and HH:mm, or
  minutes from now. Code works out the date and turns it into an instant in the person's time zone
  (`whenOf`, `src/core/time.ts`). The first version asked the model for a full local date, and
  gpt-4.1-nano asked the person "what is the date tomorrow?" instead. A time that has passed, an hour a clock change skips, or one more
  than a year ahead is refused with the reason, and the turn note gives the local time now.
- Kid never asks the person the date, the time or their time zone: `ask_person` refuses those
  questions in code and hands Kid the values. Questions about what the person wants ("what time
  would you like?") still go through. gpt-4.1-nano asked "what is the exact date for tomorrow?"
  even with the date in its turn note.
- The person's time zone comes from `timeZoneOf`: the playground sends the browser's, and the
  server uses `DEFAULT_TIME_ZONE`, then Africa/Lagos.
- `reminders_list` and `reminders_cancel` work on the person's own reminders only.

**Not built yet:** quiet hours (a reminder asked for at night moves to the morning), and repeating
reminders.
