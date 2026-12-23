# Deploying Kid

## Cloudflare Workers (free, always on)

Kid runs as one Worker, with a Durable Object per person (decision 0025). It needs a free
Cloudflare account and a free OpenRouter key. Every command runs in your own terminal, in
`~/Desktop/mini-harness`. You never paste a secret into a chat or a file.

**1. Sign in to Cloudflare.** This opens your browser:

```bash
npx wrangler login
```

**2. Make the invite secret.** It goes to Cloudflare and into your Mac's keychain, and you never see it:

```bash
S=$(openssl rand -hex 32) && printf %s "$S" | npx wrangler secret put INVITE_SECRET && security add-generic-password -U -a kid -s kid-invite-secret -w "$S" && unset S
```

**3. Add your OpenRouter key.** It asks for the key without showing it:

```bash
read -s "K?OpenRouter key: " && printf %s "$K" | npx wrangler secret put OPENROUTER_API_KEY && unset K
```

**4. Deploy.** It prints your address, `https://kid.<your-subdomain>.workers.dev`:

```bash
npx wrangler deploy
```

**5. Invite each person.** A person's id is lowercase letters, digits and dashes:

```bash
INVITE_SECRET=$(security find-generic-password -s kid-invite-secret -w) npm run invite -- ada https://kid.<your-subdomain>.workers.dev
```

Send each person only their own link. Opening it signs them in on that browser. To cut someone
off, add their id to `REVOKED` in `wrangler.toml` and deploy again.

**Watch it run:**

```bash
npx wrangler tail
```

**Deploy on every push.** In the Cloudflare dashboard, go to Workers & Pages → kid → Settings →
Builds and connect the GitHub repository. Secrets stay as you set them.

### What's free, and what isn't

- **Cloudflare Workers Free:** 100,000 requests a day, 10 ms of CPU per request, 5 GB of storage.
  An open Kid tab uses about 2,400 requests an hour, and a hidden tab far fewer.
- **OpenRouter free models** (`MODELS` in `wrangler.toml`) allow about 50 requests a day with no
  credits, and 1,000 a day once the account has bought $10 of credits. A message takes one to four
  model calls.
- **Web search** costs per search, so it's off. Set `WEB_SEARCH = "on"` to turn it on.
- **Faster models:** add a paid model after the free one in `MODELS`. It's used only when the free
  one can't answer.

### Try it locally first

Put a test `INVITE_SECRET` (32+ characters) and your `OPENROUTER_API_KEY` in `.dev.vars`, which git
ignores, and run:

```bash
npm run cloud:dev
```

## Your own server

The playground also runs in Docker behind an access code (decision 0024): `Dockerfile` and
`fly.toml`. It keeps one chat for everyone, so use Cloudflare for real use.
