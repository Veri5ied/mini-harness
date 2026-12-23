# Deploying the playground

Read decision 0024 first. Whatever the host, you set two secrets yourself:

- `ACCESS_CODE`: at least 12 characters. Share it only with the people who should use Kid.
- `OPENROUTER_API_KEY`: everyone with the code uses this key and spends its credits.

Never put either in a file in this repo, or in a chat.

## Fastest: Cloudflare Tunnel from your Mac (free, about 5 minutes)

It's up only while your Mac is awake and the playground is running.

```bash
brew install cloudflared
```

In one terminal, start Kid with the code and your key (`read -s` asks for each one without showing it):

```bash
cd ~/Desktop/mini-harness && read -s "ACCESS_CODE?Access code: " && read -s "OPENROUTER_API_KEY?OpenRouter key: " && export ACCESS_CODE OPENROUTER_API_KEY && PROVIDER=openrouter MODEL=google/gemini-3.1-flash-lite DB_PATH=data/kid.db npm run play
```

In a second terminal:

```bash
cloudflared tunnel --url http://localhost:3000
```

It prints a `https://….trycloudflare.com` link. Open it, enter any user name and the access code,
and then go to `/ui`. For a link that doesn't change, use a named tunnel on your own domain
(Cloudflare dashboard → Zero Trust → Networks → Tunnels), and you can add Cloudflare Access in front
for Google sign-in.

## Always on: Fly.io (a few dollars a month)

It runs in Johannesburg, the closest region to Lagos, with a 1 GB volume for the database.

```bash
brew install flyctl
```

```bash
fly auth login
```

```bash
cd ~/Desktop/mini-harness && fly launch --copy-config --no-deploy --name kid-<something-unique>
```

```bash
fly volumes create kid_data --size 1 --region jnb
```

Set the secrets. Each command asks for its value, which stays out of your shell history:

```bash
read -s "V?Access code: " && fly secrets set ACCESS_CODE="$V" && unset V
```

```bash
read -s "V?OpenRouter key: " && fly secrets set OPENROUTER_API_KEY="$V" MODEL=google/gemini-3.1-flash-lite && unset V
```

```bash
fly deploy
```

Open `https://kid-<something-unique>.fly.dev/ui`. To check that it's running, use `fly logs` (it
should print the services line).

The same `Dockerfile` runs on Railway or Render. Give it a persistent disk mounted at `/data`,
keep one instance always on (reminders need the clock), and set the same two secrets.
