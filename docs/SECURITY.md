# Security

Opus reads your email and knows your money, so it is built to be reachable by you and nobody else.
This page says what protects it, what it assumes, and how to check.

## The main rule: keep the real Opus private
The live Opus is **not** meant to be on the public internet. In the Docker setup it listens on `127.0.0.1` inside a container
that shares a Tailscale container's network, so it is only reachable from your own devices ([DEPLOY.md](DEPLOY.md)).
`npm run check:deploy` fails if that ever changes.

If you want something to show on a public site (your portfolio), use the sample-data demo instead: [EMBED.md](EMBED.md).
It is a separate static build with no server and none of your data.

## Layers
**Who can get in**
- A password (12+ characters), sessions that expire, and a constant-time check for the access token.
- Sign-in lockout after repeated wrong tries, plus an alert in the dashboard and on your phone.
- The server answers only to host names you use (`localhost`, IP addresses, `*.ts.net`, and `ALLOWED_HOSTS`). This stops
  DNS-rebinding, where a hostile web page points its own domain at your private address.
- The caller's address is taken from `X-Forwarded-For` only when the connection comes from this machine, and only the
  last entry (the one our own proxy added). A forged header cannot dodge a limit or pass as local.
- The "set the first password from this PC" shortcut only works for a direct local connection, never a forwarded one.

**Notifications** (details in [NOTIFICATIONS.md](NOTIFICATIONS.md))
- Push goes only to real push services (Apple, Google, Mozilla, Microsoft) over https. A device address anywhere else is refused, so a signed-in caller cannot make the server call an internal address.
- The push private key is sealed with your master key. Registering a device, sending a test and reading the inbox all need a sign-in, and test pushes are limited to 5 a minute.
- Money alerts use a small model only to choose a level (urgent, notify, quiet) and a one-line reason. It gets plain facts (amounts, shop names as data), never account numbers, and cannot take any action. What reaches your phone is built by code, safety floors stop it from silencing a likely double charge or a fee, and it stops being asked when your monthly API limit is reached.
- Alert text that came from email (a client's name, a subject) is stripped of control characters and capped before it is stored or sent. Security alerts cannot be muted. "Hide details" keeps names and amounts off the lock screen.

**How much a caller can do** (per caller, per minute; `agent/src/security.ts`)
| Kind | Limit |
|---|---|
| Sign-in, first password, change password | 12 |
| Contract email send | 5 |
| Unlock a PDF, file upload | 10 each |
| Anything that calls the model (Ask, runs, approving) | 12, and at most 2 running at once |
| Website form ingest | 20 |
| Everything else in the API | 240 |
| Page and asset requests | 300 |

Over the limit gets `429` with `Retry-After`. Connections are also cut off if they are too slow
(headers 15 s, whole request 5 min), URLs over 2 KB are refused, and only GET, HEAD, POST, PUT and DELETE are accepted.

**What a page can do** (headers on every response)
- `Content-Security-Policy`: scripts only from Opus itself (and Plaid's Link script), no inline scripts, no `eval`,
  no plugins, `frame-ancestors 'none'` so no other site can put Opus in a frame (clickjacking).
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`
  (camera, microphone, location off), `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`.
- `Strict-Transport-Security` when the request came in over HTTPS.

**Injection**
- SQL: every query uses placeholders. One internal `VACUUM INTO` escapes its path.
- Email headers: values from incoming mail or from the model are checked for line breaks and encoded
  (`agent/src/mailsafe.ts`), so a crafted email cannot add a hidden Bcc to a draft or a contract email.
- Cross-site scripting: the dashboard has no `innerHTML`-style sinks, and uploaded files are always sent as downloads.
- Spreadsheets: text that starts with `=`, `+`, `-` or `@` is neutralised in generated CSV files.
- Files: static paths use a real path comparison and refuse hidden files, so they cannot escape the dashboard folder.
- Logs: control characters and line breaks are flattened in activity entries, so a subject line cannot forge log lines.
- Errors: a 500 never includes file paths, stack frames or database messages.
- Prompt injection: text from email and PDFs is passed to the model as untrusted data, and the model has no tool that can
  send, delete or cancel (`npm run safety`). The worst a malicious email can do is make a draft you then read.

## Checking it
```
cd agent
npm run check            # typecheck, email-safety rules, deploy rules
npm run test:security    # building blocks, then attacks against a running server
```
`test:security` starts the real server and tries malformed URLs, path traversal, a bad Host, oversized and malformed
bodies, forged forwarding headers, and floods. Each protection was also broken on purpose to confirm the tests notice.

## Things this does not cover
- Someone who already has your unlocked phone, your Tailscale account or the server itself.
- The in-memory rate limiter resets when Opus restarts, and is per caller address, not per account.
- Your Anthropic, Google and Plaid accounts. Use their own limits (a Console spend limit, Google's security checkup).
- The `uuid` advisory reported through `exceljs` is accepted: it concerns calls that pass a buffer to `v3`/`v5`/`v6`, which Opus
  never makes (it only generates random IDs). Forcing the fix would downgrade `exceljs` to a very old version.

## Reporting a problem
If you find a vulnerability, please use GitHub's private "Report a vulnerability" option on the repository's Security tab
instead of opening a public issue.

## Hours, paystubs and the one password Opus keeps

- **The phone's key** (OwnTracks) is made on the server, shown once and stored only as a SHA-256 fingerprint. It opens one
  door, `POST /api/owntracks`, which can only record "arrived" or "left" for the circle you named. It reads no state, changes
  nothing else, and your dashboard login does not work on that door. Positions in the message are dropped before storage.
- **The paystub password** is the one password Opus stores for you, because opening a locked PDF on its own needs it. It is
  sealed with the same key as your bank token, used only to open paystub PDFs, and is never sent to the model, logged,
  put in the dashboard state or shown again. You can remove it at any time. Attachments you unlock by hand from Ask are
  still never stored.
- **Figures from a paystub are checked before they are trusted** (real recent dates, net not above gross, sensible
  ranges). The paystub text is untrusted data and the model that reads it can only record those figures.

## Calendar feed and quick capture

- **The calendar address is a secret** (anyone holding it can read your calendar), so it is sealed with the same key as your
  bank token and only its host name is ever shown. Opus can read the calendar and cannot change it. Event descriptions are
  never kept or shown to the model, only title, time and place.
- **Opus fetches a web address you typed, from inside your private network**, which is the classic way to be talked into
  reading things only the server can reach. So: https only, no passwords in the address, the normal port only, and every
  address the name resolves to (checked at the moment of connecting, so a name that changes its answer cannot slip through)
  must be a public one. Private ranges, loopback, link-local (including the cloud metadata address), Tailscale's 100.64.0.0/10,
  IPv6 private and mapped addresses, and `.ts.net` names are refused. Redirects are followed by hand, at most three, and each
  hop is checked again. The answer is limited to 2 MB and 10 seconds.
- **The capture key** (iPhone Shortcut) is made on the server, shown once and stored only as a SHA-256 fingerprint. It opens
  one door, `POST /api/capture`, and your dashboard login does not work on it. It is rate limited and counted against the AI
  limit. A capture can only set a reminder (applied at once) or queue a change for your approval. It has no mail, web,
  document or memory-from-file tools, so a shared file cannot talk Opus into anything. Files accepted: PDF, photos, text,
  Word, Excel, up to 6 MB.
- **Briefs are written by code, not a model.** They cannot be talked into saying anything that is not in your own data.
- **Doing things at once is guarded.** Reminders and calendar files made on request are applied immediately, but only if Opus read nothing from outside in that answer; otherwise they queue for your approval. Prior chat turns are not tracked, which is a known limit.
