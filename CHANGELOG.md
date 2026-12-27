# Changelog

## Unreleased
### Your pay period starts when you say it does
- **Fixed:** Opus guessed that a pay period ends 6 days before payday, and showed the dates as if it knew. It now says when they are a guess, with a button to fix them.
- Say "my pay period starts tomorrow" in Ask, or pick the day under Money, Pay, Settings. No counting days back from payday.
### Invoices, made in chat
- **"Invoice Dana for the retainer"** or **"Invoice Sam $400 for the car shoot"** makes a finished PDF in the Jaded Media branding and shows it under the answer. Change it, mark it paid or undo it the same way.
- A retainer or balance takes its lines and prices from the client's contract. The two always add up to the contract's total.
- **Download PDF is right there in the chat**, as the one main button. Ask for an older invoice and it comes back with the same button. A new invoice never waits for a tap, even after Opus read an email.
- **Sending stays your tap.** Send the PDF yourself, or press Send and Opus emails it once, to the address on the screen.
- Clients has a list of invoices. One past its due date shows on Today until it is paid.
- Set once: how clients pay you, under Clients, Pricing & terms, or by telling Ask. A tax number is needed only if you charge tax.
- Tests: `test:invoices`, and an invoice journey in `check:live`. `docs/INVOICES.md`.
### Tell Opus to change something, and it does
- **Ask can change almost everything in Opus**, 52 kinds of change instead of 6: hours, what a day pays, budget, goals, bills, how purchases are filed, reminders, rules, memory, calendar events it added, clients, contracts, prices, drafts, alerts, briefs, quiet hours and how it looks. It does it first and says so in a sentence. `docs/ACTIONS.md`.
- **Days that pay differently.** "Change my pay for today to double time" now works, along with any rate, one amount for the day, or money on top. It counts in your pay period and in the paystub check.
- **Undo for all of it**, by button or by saying "undo that". It puts back exactly what was there, and refuses if you changed the same thing since.
- **Changed default:** budget changes and new rules you ask for are now made at once, like reminders were. "Do it straight away" has one switch for each part of Opus.
- A price or an ending you correct on a subscription is no longer overwritten by an older receipt.
- Still yours alone: sending email, real money, passwords and bank links. A change asked for in an answer where Opus read an email, a file or the web still waits for your tap, and so does deleting a file.
- Tests: `test:changes` does and undoes every kind. `npm run eval -- --live --suite=commands` scores the real model on 14 plain commands.
### Finish a draft in Gmail
- **Open in Gmail** on every draft. On an iPhone it opens the Gmail app: a reply in its conversation, a new email filled in. Other email links open the app too. Google does not document these links, so there is a second way under the button. `docs/INBOX.md`.
- **Opus and Gmail keep the same draft.** Before, changes you made in Opus stayed in Opus until you sent, and changes you made in Gmail never reached it.
- **Fixed:** a draft you had already sent from Gmail stayed on the list, and pressing Send in Opus sent it a second time.
- **Fixed:** a reply could point at its own draft instead of the email it answers.
- **Fixed:** a draft that changed somewhere else while it was open kept showing the old words, and closing it saved them over the new ones.
- No new permissions. Check: `test:gmailsync`; `check:live` now opens drafts as an iPhone and as a computer.
### A new mark, and an opening to match
- **The mark is a snake closing on its own tail with a half note looped through it:** the o and the p of Opus. It replaces the car everywhere: header, sign-in, browser tab, phone icon and launch screens. Along its back: ORIGO, ΕΝ ΤΟ ΠΑΝ, FINIS.
- **A new opening.** About ten seconds the first time on a device, about three and a half after that. Tap or press a key to skip. Search "Play the opening again" to see all of it. Still under "reduce motion".
- The launch screen and the loading screen hold a single light, which the opening picks up where it stands.
- Icons already on a home screen keep the old picture until Opus is removed and added again. `docs/SETUP.md`.
- Everything is drawn by one script (`dashboard/scripts/mark`). Checks: `check:opening` is new, `check:logo` covers the new files.
### Updates reach an open Opus
- **Fixed:** an Opus left open on the phone kept running the old version after the server was updated, until it was fully closed. It now checks when you come back to it and loads the new version. If you were typing, in a chat or in a drawer, it offers a button instead. `npm run check:update`.
### Blood orange: a new look
- **Dark by default, bright if you want it.** Near-black with one lit orange, and a bright version on blood orange paper. Every colour is in `dashboard/src/theme.css`, and each build checks that all of it is readable. `docs/design/opus-style.md`.
- **Today** opens on one red card: the first thing that needs you, what is missing, and one button. The day in one line sits above the tabs.
- **Money** shows one big figure and the next 30 days built from blocks you can count. Tap a price to see what would be left, or the day you can buy it. Coming up now includes your pay.
- **Reply** asks for each missing detail and writes your answer into the message as you give it. The message has to be complete before Send works. "Later" replaces "Save": it keeps your changes and closes.
- **Ask** says a plain yes or no first, large, with the reason and the working under it. In the demo, "Can I afford $250 this week?" now works on the sample figures.
- New type (Bricolage Grotesque, Geist Mono), recoloured logo and icons, and launch screens for iPhone 16 to 18 Pro and Pro Max.
- Checks: `check:colour` and `check:reply`; `check:outlook` and `check:live` follow the new pages.
### One reading of your life, a calmer app, a lighter server
- **What needs you, and why.** Today opens on one list built from mail, money, calendar, clients and work, each item with its reason, its source and whether it is a fact or an estimate. Dismiss lasts until the facts change. The briefs, Ask and notifications read the same list. `docs/ATTENTION.md`.
- **One timeline** for appointments, payments, pay, reminders and client dates, with filters.
- **It notices** overlapping appointments, two clients on one date, follow-ups you promised, contracts gone quiet, late deliveries, yearly renewals, charges after something ended and possible double charges.
- **Rules you make:** a time, payday, a charge, a low balance, an email or an event can send you a message or write a brief. Nothing else is possible.
- **Money:** late pay, a 90-day and one-year view, the effect on savings goals, and which account pays each subscription, which you can correct.
- **Briefs** for the evening and the month. **Clients** have stages and a promised date. **Notes** can end on a date.
- **The app is redrawn.** Six places instead of seven, Money in five parts, notifications as a plain list, and a search that answers "can I afford 600" on the spot. If Opus can't be reached it keeps your last real numbers and says so; it never shows sample ones.
- **Lighter:** idle memory 256 to 46 MB and dashboard data 192 to 20 ms on a development machine. `docs/PERFORMANCE.md` has the method and the limits.
- **Safer to run:** memory and log limits, a clean stop, one heavy job at a time, slower retries after failures, and a System page. Activity log lines older than 180 days are now removed.
- **Fixed:** the saved copy of the app in the browser grew without limit; mail could be sorted twice at once; two approvals could share an id; fonts were fetched from Google.
- Removed: the orbit, meter and old timeline pieces, and the full `googleapis` package (two small ones replace it).
### Financial outlook: Opus looks ahead
- **One outlook card** on Today and Budget replaces the Payday, Spending, Saving and 30-day charges cards: a status (Comfortable, Stable, Tightening, Tight, At risk) with reasons, what is free to spend today and after your next pay, the lowest balance ahead, one recommendation, the best window for bigger purchases, and the next two weeks of payments with the account each comes from. Details, settings and a purchase test open on demand. `docs/OUTLOOK.md`.
- **Accounts everywhere.** Balances are kept from each sync, and accounts are named the short way (Visa •••• 4821). Subscriptions say which account pays them and how Opus knows (confirmed, last charge, predicted), or that it is not known yet. Savings and available credit are never counted as spending money.
- **Card payments without double counting.** What you owe is paid from chequing on the due date (estimated from your past payments unless you set it); new charges count when they happen.
- **Test a purchase** in the card or in Ask ("can I afford a $600 bike this week?"). It never promises affordability and never suggests borrowing.
- **Alerts that look ahead.** A tight stretch coming notifies once (louder only if it gets worse), a big purchase that made things tighter is named, and when it passes the alert is marked resolved. The bell folds resolved items away.
- **Briefs** open with the outlook and the week's payments, and only include guidance, savings and changes when there is something to say.
- **Google: no more weekly "Login expired".** The app is published, so the 7-day countdown is gone. Opus now reports real problems only (a revoked sign-in or a missing permission), once, and clears it when Google works again. Network blips show as "temporarily unavailable" under Activity, Integrations, without notifying.
- Tests: `test:outlook` (hand-worked scenarios), `test:outlook-notify`, `test:google`; dashboard `check:outlook` at 440px, 375px and desktop.
### Replies, new emails and calendar
- **Edit and send from Opus.** A reply Opus wrote opens as an editor (To, Subject, message). Press Send, with 10 seconds to Undo. Sending is guarded: one code path, exactly what you saw, nothing with a `[CONFIRM]` left, a daily cap, and a restart cancels countdowns.
- **Email from chat.** "Email X about Y" writes a new draft for you to review and send.
- **Who needs a reply, worked out for you.** Unsubscribe links, no-reply addresses, whether you ever wrote to them, and what you do with drafts teach Opus who is a mailing list. "No reply needed, and never from this sender" is one tap, and everything learned is listed on Activity.
- **Calendar events go straight into Google Calendar** with Undo. Needs one more `npm run auth` for the new permission; until then it falls back to a file.
- The Google sign-in accepts the address pasted from the browser when Opus runs on another machine. `docs/INBOX.md`.
### Do it straight away, and a better phone layout
- **Asking means doing.** When you ask Opus in Ask or quick capture to set a reminder or make a calendar file, it happens at once and the reply shows an **Undo** button. Budget changes wait for a one-tap **Do it** in the reply (switch them to automatic in Activity, off by default). Opus can never send, pay or delete.
- **Safety guard.** If Opus read outside content while answering (email, a file, the web, shop names, your calendar), every change waits for your tap, whatever the switches say. Only the current answer's reads count; earlier messages in the same chat are not tracked.
- **Undo** refuses when what it would touch has changed since (a reminder that already fired, a budget line you edited).
- **Phone pass.** Hover effects only on devices that hover; compact banners; the Home Screen tip only on Today; the tab bar steps aside and the composer unpins while the keyboard is open; filter rows and starter ideas scroll sideways; settings rows, the Models table and action buttons laid out for thumbs.
### Model router and evals
- **Model router.** Every job has a tier: fast and cheap for sorting and reading (mail triage, card vendors, money alerts, paystubs, quick capture), strong for writing and planning (Ask, drafts, inquiries, cancellations, the subscription scan). Move any job to the other tier from the new **Models and cost** panel on Activity. Unknown jobs and damaged settings fall back to the careful model.
- **Cost and latency per job.** Every model call is now timed. The panel shows calls, average time and cost this month for each job.
- **Evals.** `npm run eval` scores 26 anonymised cases (triage, capture, hostile text, money alert levels) with plain code. Mock mode proves the runner; `--live` measures the real model and compares with a saved baseline. `docs/EVALS.md`, `npm run test:evals`, `npm run test:router`.

### Opus speaks first
- **Morning brief and weekly money review**, written by code from your own numbers (no model, so free and cannot make things up). Saved on Today and sent as one short notification, once a day at the time you choose.
- **"You haven't replied to X"**: threads waiting on you for three days or more, checked against the live thread so answering from your phone clears it. Each is mentioned once.
- **Read-only calendar** from your private subscribe address (sealed, public https only, rebinding-safe, redirects rechecked). Feeds the brief and Ask ("what is on Thursday?").
- **Quick capture** from an iPhone Shortcut with its own key: dictate "remind me..." (set at once) or share a receipt (read, nothing changed). Budget changes and calendar events still wait for your tap. Capture has no mail, web or memory-from-file tools.
- **Dictation** button in Ask where the browser supports it.
- `docs/PROACTIVE.md`, SECURITY.md section, `npm run test:proactive`.

### Ask can act, and remembers
- **Changes through the approval queue.** Ask can propose a reminder, a budget move, a budget change or addition, and a calendar file. Each waits in Approvals showing exactly what will happen (written from the checked details, not by the AI) and only your tap does it. Checked again at approval time; a budget that changed since says "Not done". Background jobs reading email cannot queue changes.
- **Reminders** fire as a notification when due, show on Today, and can be cancelled.
- **Memory.** Notes are rules, preferences or facts, can be edited, and Opus corrects a note instead of adding a second. Rules come first in what Opus is told.
- `docs/ACTIONS.md`, `npm run test:actions`, `npm run test:memory`.

### Hours and pay
- **Hours from your phone.** OwnTracks has a circle around your work and tells Opus only when you arrive and when you leave. No position is ever received, stored or logged. Each shift asks "Is this right?" and only confirmed shifts count. Drive-bys under 10 minutes are dropped, a quick return continues the same shift, and a shift that never ended asks you instead of guessing.
- **What you should be paid.** Confirmed hours times your rate for each pay period, with weekly overtime (default after 40 hours at 1.5x) and optional rounding. After-tax is an estimate learned from your paystubs.
- **Paystubs read from your email.** Opus opens the locked PDF with a password you save once (sealed on your server, never shown to the AI, the log or the page), reads six figures, checks every one, and compares the paystub with your hours and with the deposit that lands in your bank. Under, over or matching, with the working shown. Each is told once.
- Ask can answer "how many hours have I worked and what should I be paid?". The payday alert says what your confirmed hours come to.
- New card on the Budget page, `docs/WORK.md`, `npm run test:work`, and a security test that the phone's key opens nothing else.
### Scrolling (fixed)
- **Root cause:** `html, body { overflow-x: hidden }` turned the page body into a scroll container, and `overscroll-behavior: none` on it stopped wheel and touch scrolling from reaching the real page. Scrolling only worked when the pointer was over a fixed or sticky element, which is why it felt random, mostly on PC. Now `body { overflow-x: clip }` (clipping without becoming a scroller) and the overscroll rule sits on `html`.
- The page background is a fixed layer instead of `background-attachment: fixed`, which repainted the whole window on every scroll frame.
- Drawers, the palette and the More sheet hold the page still behind them and scroll on their own, with a counted lock so stacked overlays cannot leave the page stuck.
- Changing tab starts at the top; opening Ask no longer jumps the page; Ask only follows new messages when you are already near the bottom.
- The scrollbar space is reserved so short and long pages are the same width; phone heights use `dvh`; `j`/`k` no longer smooth-scroll against the wheel; the timeline strip no longer traps vertical scrolling.
- The panel glow runs once per frame and not while scrolling; a focused number box no longer eats the wheel; the orbit pauses while scrolling, draws at 30 fps and reads colours only when the theme changes.
- `npm run check:scroll` (desktop and phone) keeps this honest. It fails if the old rule is put back.

### Logo (redesigned)
- New mark: a fine open ring with the Opus car driving through the gap, in front of the ring's thin side and behind its thick left stroke. Gold with a metallic highlight and an ember tail. Drawn by `dashboard/scripts/make-logo.mjs` from the car outline in `CarMark.tsx`; replaces the diamond and the earlier script O.
- Updated everywhere: nav, boot animation, orbit centre, favicon, iPhone and Android icons, and launch screens. `npm run check:logo` keeps the generated files honest.
- `demo-check` and `EMBED.md` now name `https://olufunmbidev.vercel.app`, the origin `vercel.json` allows.

### Notifications
- A bell inside Opus keeps every alert, with an unread count, and tapping one opens the right page. Works in the nav, the phone top bar and the More sheet.
- Push alerts to your iPhone (from the Home Screen app, iOS 16.4+), Android and desktop browsers. Per-device on/off, a test button, per-kind switches, quiet hours in your time zone, a ten-per-ten-minutes burst limit, and an option to keep names and amounts off the lock screen. Urgent alerts (new clients, security) ignore quiet hours; security cannot be muted.
- The Home Screen icon shows the unread count.
- Opus makes its own push key (private half sealed) and sends only to real push services, so it cannot be aimed at an internal address. Telegram stays as a backup. New: `npm run test:notify` and `npm run check:sw`. See `docs/NOTIFICATIONS.md`.

### Money alerts
- Every little thing to do with money now shows up in the bell: each purchase, deposit and refund, your paycheque landing (and payday itself), bills and renewals coming up, price changes, budget lines at 80% and over, late pay, and a bank that needs you to sign in.
- Opus decides which are worth buzzing your phone: urgent, notify or quiet, each with a one-line reason. Routine purchases are quiet for free; the rest are judged by a small model in one batch. It can only pick a level, the phone text is built by code, safety floors stop it silencing a likely double charge, a fee, a large purchase or late pay, and plain rules take over if the model is down or the monthly API limit is reached.
- You stay in charge: modes (Let Opus decide, Everything, Only big ones), a "big" amount, switches for spending, income, bills and budget, and per-shop "never/always alert" from an Adjust button under each alert.
- New: `npm run test:money`. `BANK_ALERT_OVER` now sets the default "big" amount.

### Boot screen
- The opening animation is now just the mark and the name "OPUS": the tagline, the gradient line and the separate car are gone, and it ends a little sooner.
- `npm run build` now fails if `styles.css` has unbalanced braces (a stray brace can silently disable every rule after it).

### Security
- Rate limits per caller and route, a cap on concurrent model calls, a Host check (DNS rebinding), a strict CSP and other headers, request timeouts, safe static paths, and generic 500 errors. See `docs/SECURITY.md`.
- Fixed: a single malformed URL could crash the server. Fixed: email header injection in reply drafts, new drafts and contract emails. Fixed: the static-file check could be fooled by a sibling folder.
- `npm run test:security` attacks a running server; every protection was also broken on purpose to confirm the tests notice. Safe `npm audit` fixes applied.

### Portfolio demo
- Deploy the demo with Vercel Root Directory = `dashboard` (`dashboard/vercel.json`); the root `vercel.json` is kept in sync and `check:demo` fails if they differ.
- Public sample-data build (`npm run build:demo`) with no network access, `?embed=1`, Vercel config, and `npm run check:demo` (in `dashboard/`). See `docs/EMBED.md`.

### iPhone web app
- Phone layout: four-tab bar with a More sheet, safe-area handling, 44px tap targets, 16px inputs (no iOS zoom), dynamic viewport height.
- Refreshes when the app returns to the foreground; refresh button in the top bar; one-time "Add to Home Screen" tip on iPhone Safari.
- iPhone launch screens, tighter manifest, home-screen shortcuts (`/?tab=ask`).
- `dashboard/scripts/mobile-check.mjs` tests every page in an iPhone-sized browser.

### Logo and colour
- New car-inspired "O" mark replaces the diamond: nav, boot screen, orbit centre, favicon and all app icons.
- Ember, teal, violet and copper accents added to the black and gold look; the orbit, charts and category colours use them.

### Secrets
- `agent/scripts/reveal.ts` (`npm run reveal`) prints sealed `.env` secrets in plain text on the computer that sealed them, so they can be moved to a server. Only the secrets Opus keeps can be requested. Covered by `npm run test:reveal`.

### Deployment
- Docker and Tailscale setup: multi-stage `Dockerfile`, `docker-compose.yml` (Opus shares a Tailscale container's network, no published ports), `tailscale serve` config (no Funnel), `.dockerignore`, `.env.example`, `deploy/backup.sh` (data and key in separate archives), and `docs/DEPLOY.md`.
- `npm run check:deploy` (part of `npm run check`) fails if the setup could expose Opus or leak secrets.
- Not yet run against a real Docker daemon, Tailscale account or server. See DEPLOY.md.

### Approval queue
- New approval queue page: summary strip, kind filter and sort, cards with the linked subscription facts and an "if you approve" line, details drawer, keyboard shortcuts (j/k/a/d/Enter/Esc), plain-language safety tiers, and a decided history.
- Undo for "Not now": `POST /api/approvals/:id/undo` (dismissed items only, refuses duplicates), a ten-second undo bar with the `u` key, and Undo buttons in the history and drawer. Covered by `npm run test:undo`.
- Fixed: sample approvals now show as pending in preview mode.

### Design
- Final direction: the original Opus palette and fonts, plus pieces of NitroDrp (dot grid, `$` eyebrows, gold marker and cursor, mono labels, offset shadows, dashed cards). Earlier Obsidian Pop and NitroDrp-palette attempts are superseded.
- Restyled to the NitroDrp look: Night Signal (dark) and Concrete Signal (light), dot-grid ground, Space Mono headlines with `$` eyebrows, lime marker and cursor, offset-shadow cards and buttons, orange primary actions.
- Earlier Obsidian Pop work below is superseded.
- New Obsidian Pop palette: ground `#0A0A09`, gold `#CFA349`, pink, orange, burgundy and green signals.
- Fonts changed to Newsreader (headlines), Space Mono (labels) and Inter (body).
- Hard-edged cards with offset shadows, flat black ground, no gradients on figures.
- Boot screen, car mark and orbit retuned to the new gold.
- Light theme retuned to the same tokens.
