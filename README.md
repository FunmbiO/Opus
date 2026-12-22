# Opus

A personal assistant for your mail, money, calendar and clients, powered by Claude.

**What it does:** opens on what needs you and why. It sorts your Gmail and drafts replies, looks ahead at your bank balance, puts appointments, payments and deadlines on one timeline, tracks subscriptions and clients, and tells you when a rule you made comes true. See [docs/ATTENTION.md](docs/ATTENTION.md).

An **Ask** page lets you chat with it: search your inbox or the web, or have it draft a reply. `Ctrl K` (or the search button) jumps anywhere and answers "can I afford 600" without a model.

**What it can never do:** delete or trash mail, pay, move money or cancel anything. An email goes out only when you press Send on it, with 10 seconds to undo. `npm run safety` checks this.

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
`docker compose up -d --build` runs Opus behind Tailscale, with no port open to the internet. `npm run check:deploy` enforces that. See [docs/DEPLOY.md](docs/DEPLOY.md), which also lists what has and has not been tested. It is built for one 2 GB server: [docs/PERFORMANCE.md](docs/PERFORMANCE.md).

## Approval queue
Opus also looks ahead with your money: it works out when a tight stretch is coming, what is free to spend, and when a bigger purchase fits, from your real balances and bills. See [docs/OUTLOOK.md](docs/OUTLOOK.md).

Alerts reach your phone as push notifications (and a bell inside Opus), with quiet hours and a lock-screen privacy option. See [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).

Opus can also count your hours at work from your phone (OwnTracks tells it only when you arrive and leave), work out what you should be paid, read your locked paystub from email and tell you if the paystub or the deposit is under or over. See [docs/WORK.md](docs/WORK.md).

Anything with consequences waits in the queue for you. Approving only makes Opus write the steps; it never cancels or sends for you. Keys: `j`/`k` move, `a` approve, `d` not now, `u` undo, `Enter` details. See [docs/approval-queue.md](docs/approval-queue.md).

## Cost
Target low $20s a month; alert at $100 (Telegram/console). Per-run cap $0.25, hard stop at $100. Triage uses Haiku, drafts use Sonnet, bulk senders are sorted by rules for free.

## Design
Black, paper and one gold. Flat pages, thin lines and clear type instead of cards; green and red only for money and safety; anything projected is drawn dotted. See [docs/design/opus-style.md](docs/design/opus-style.md).

![Opus dashboard](docs/design/screens/op-today.png)

## Layout
- `agent/` the agent, API server and SQLite. `src/tools.ts` is the complete list of what the model may do.
- `dashboard/` React + Vite UI. Installs on an iPhone as a web app. `shared/audit.json` is sample data.
- `seed/` your own setup (git-ignored). The `*.example.json` files are the generic templates.
- `deploy/` Tailscale and backup files for the Docker setup.
- `docs/` everything else. Start at [docs/README.md](docs/README.md).

## Checks
```
cd agent && npm run check          # types, email-safety rules, deploy rules
npm test                           # all 20 test suites
npm run build && npm run bench     # speed and memory, on made-up data
npm run check:live                 # the real server and dashboard in a browser (needs Playwright)
cd ../dashboard && npm run check:demo   # the public demo
```

## License
MIT. See [LICENSE](LICENSE).
