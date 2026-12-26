# Opus that speaks first

Things you do not have to ask for, plus two ways to get things in without opening the app.

## Briefs

Written by plain code from your own numbers (no model, so free, instant and unable to make things up). Each is saved on Today
and sent as one short notification.

- **Morning brief** (default 7:30): your calendar today, threads waiting on your reply, approvals and drafts waiting, today's
  reminders, bills due in the next three days, safe to spend per day, payday, and shifts to confirm. If nothing needs you it
  says so.
- **Evening brief** (off until you turn it on, 8:30pm): what tomorrow holds, so nothing starts as a surprise.
- **Weekly money review** (default Sunday 6pm): this week's card spending against last week's (transfers left out), the three
  biggest categories, budget lines near or over their limit this month, free money left, goals behind plan, hours worked.
- **The month behind you** (the 1st, 9am): what came in, what went out, what changed.
- Each is made once a day at or after its time. If the server was off all morning, no stale "good morning" appears at 2pm.
- Change the times or switch either off under Settings, **Automations**. "Write now" replaces
  today's brief.

## "You haven't replied to X"

Threads Opus marked as waiting on a person, older than three days and newer than thirty, are checked against the live thread:
if your own address sent the last message (even from your phone or Gmail itself) the thread is cleared. What remains is listed
in the morning brief. Each thread is mentioned once so it never nags.

## Calendar (read only)

Paste the private subscribe address from Google, Apple or Outlook (Google Calendar: Settings, your calendar, "Secret address in
iCal format"). Opus reads it every 30 minutes and keeps the next 60 days, including repeating events and all-day events, in your
time zone. It feeds the brief and Ask ("what is on Thursday?"). It cannot change your calendar. See SECURITY.md for how the
address is protected.

## Quick capture from your iPhone

Make a key under Settings, Connections, then build a Shortcut. Opus shows the steps with your own address filled in. In short:

1. Dictate Text, then Get Contents of URL: `POST https://your-opus/api/capture`, header `Authorization: Bearer <key>`,
   header `Content-Type: application/json`, JSON body `{"text": <Dictated Text>}`.
2. Get Dictionary Value `reply`, Show Notification. Put it on your Home Screen or say "Hey Siri, Tell Opus".
3. For the Share Sheet (forward a receipt): Base64 Encode the input and send `{"text": "...", "file": {"name": "receipt.pdf", "data": "<base64>"}}`.

What happens: "remind me to call the dentist Friday at 2" is set straight away (you just said it), and so is any other change
you dictate ("double time today"). `docs/ACTIONS.md` says what waits for a tap. A receipt is read and summarised. Anything else is noted. Tailscale must be on for the phone to reach Opus.

## Dictation in Ask

Where the browser supports speech recognition (Safari on iPhone does) a microphone button appears next to the box. Your words are
typed in for you to check before sending. Opus does not record or keep audio.

## Tests

`npm run test:proactive` covers the address checks, the fake-network fetch (rebinding, redirects, size), calendar parsing
(time zones, repeats, exceptions, folded lines), the brief and weekly numbers, brief timing, follow-ups and capture.
