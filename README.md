# Opus

A personal assistant for your inbox and subscriptions, powered by Claude.

**What it does (v1):** sorts your Gmail (business / school / bills / personal / junk), flags what needs a reply, writes draft replies into Gmail Drafts, tracks subscriptions, and suggests what to cancel. A dashboard shows all of it.

An **Ask** page lets you chat with it: search your inbox or the web, or have it draft a reply.

**What it can never do:** send, delete, trash, label or cancel anything. There is no code path for it. `npm run safety` checks this.

## Try it in 2 minutes (no keys)
```
cd agent && npm install && npm run demo      # fake inbox, fake model
npm run seed:mock && npm run serve:mock         # then open http://127.0.0.1:8787
cd ../dashboard && npm install && npm run build   # first time only, before serve
```
The dashboard also runs on its own with sample data (`npm run dev` in `dashboard/`).

## Go live
See `docs/SETUP.md`. In short: Anthropic API key (set a Console spend limit), Google OAuth (`npm run auth`), optional Telegram bot, then `npm run serve` with `AUTORUN=1`.

## Show it on a website
The live app stays private. For a portfolio, deploy the sample-data demo: [docs/EMBED.md](docs/EMBED.md). Security notes: [docs/SECURITY.md](docs/SECURITY.md).

## Run it on a server
`docker compose up -d --build` runs Opus behind Tailscale, with no port open to the internet. `npm run check:deploy` enforces that. See [docs/DEPLOY.md](docs/DEPLOY.md), which also lists what has and has not been tested.

## Approval queue
Opus also looks ahead with your money: it works out when a tight stretch is coming, what is free to spend, and when a bigger purchase fits, from your real balances and bills. See [docs/OUTLOOK.md](docs/OUTLOOK.md).

Alerts reach your phone as push notifications (and a bell inside Opus), with quiet hours and a lock-screen privacy option. See [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).

Opus can also count your hours at work from your phone (OwnTracks tells it only when you arrive and leave), work out what you should be paid, read your locked paystub from email and tell you if the paystub or the deposit is under or over. See [docs/WORK.md](docs/WORK.md).

Anything with consequences waits in the queue for you. Approving only makes Opus write the steps; it never cancels or sends for you. Keys: `j`/`k` move, `a` approve, `d` not now, `u` undo, `Enter` details. See [docs/approval-queue.md](docs/approval-queue.md).

## Cost
Target low $20s a month; alert at $100 (Telegram/console). Per-run cap $0.25, hard stop at $100. Triage uses Haiku, drafts use Sonnet, bulk senders are sorted by rules for free.

## Design
Opus keeps its original gold, black and paper palette, with a few pieces borrowed from the NitroDrp design: dot-grid ground, `$` terminal eyebrows, a marked headline phrase, mono labels and hard offset shadows. See [docs/design/opus-style.md](docs/design/opus-style.md).

![Opus dashboard](docs/design/screens/op-today.png)

## Layout
- `agent/` the agent, API server and SQLite. `src/tools.ts` is the complete list of what the model may do.
- `dashboard/` React + Vite UI. Installs on an iPhone as a web app. `shared/audit.json` is sample data.
- `seed/` your own setup (git-ignored). The `*.example.json` files are the generic templates.
- `deploy/` Tailscale and backup files for the Docker setup.
- `docs/` everything else. Start at [docs/README.md](docs/README.md).

## Checks
```
cd agent && npm run check          # typecheck, email-safety rules, deploy rules
npm run test:security              # attacks a running server
npm run test:undo && npm run test:reveal
cd ../dashboard && npm run check:demo   # the public demo
```

## License
MIT. See [LICENSE](LICENSE).
