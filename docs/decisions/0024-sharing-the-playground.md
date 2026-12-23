# 0024 Sharing the playground

**Question:** How does the CEO open Kid from anywhere without the page becoming a way to spend our
model key, read someone's memory or reach our machines?

**Decision:**
- The playground listens beyond this machine only with an `ACCESS_CODE` of at least 12
  characters, and refuses to start otherwise. Every request then needs the code (the browser's
  sign-in box, compared in constant time).
- With no code it also refuses any request that came through a proxy or tunnel (`X-Forwarded-For`,
  `CF-Connecting-IP`, `Forwarded`, `X-Real-IP`), so a tunnel opened by mistake shows nothing.
- `DB_PATH` keeps chats, reminders, lists and memory on disk. Chat ids are random, so a chat
  started after a restart can't see an earlier one's memory.
- One model and one key serve everyone with the code. The server's `OPENROUTER_API_KEY` is set as
  a secret on the host, so visitors never paste keys.
- It runs as one always-on process (reminders are sent by its clock) with a disk: Fly.io with a
  volume, or this Mac through a Cloudflare Tunnel. How to do each is in `docs/deploy.md`.

**Why not Cloudflare Workers today:** the harness uses `node:sqlite` and a process that ticks
every 250 ms. Workers have neither. The Cloudflare-native design would be a Durable Object per
person, holding that person's SQLite and using alarms for reminders. It fits the harness well, but
it is a port, not a deploy. Cloudflare Containers wipe their disk on restart, which would lose
reminders and memory.

**Not built yet:** separate accounts (everyone with the code shares one chat and one key), and the
Durable Objects port.
