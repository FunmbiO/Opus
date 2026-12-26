# What needs you, and what is coming

Opus keeps **one** reading of your life at a time: your money ahead, a single timeline, and a list of what deserves attention.
Today, the briefs, Ask and the notifications all read that same list, so they agree and don't repeat each other.

Plain code works it out from facts Opus already holds. No AI model is asked, so nothing is invented and nothing costs money.

## The list on Today

| Group | Meaning |
|---|---|
| **Needs you** | Only you can move it on: a reply ready to review, a decision, two appointments that overlap |
| **Worth knowing** | Nothing to do yet: a yearly renewal, a subscription on a new card, the money outlook getting tighter |
| **Waiting on others** | Someone else has the ball: a contract sent, an email with no answer |

What it looks for:

- **Mail:** replies ready to send, people waiting on you, emails you sent with no answer, and follow-ups you promised in an email ("I'll send it Friday").
- **Calendar and clients:** overlapping appointments, two clients on one date, plans on a client's date, an unsent contract close to the event, a delivery that is due or late.
- **Money:** an outlook that is getting tighter, an account that won't cover its own payments, room to catch up on a savings goal, a yearly renewal, a charge after something ended, possible double charges.
- **Work:** shifts to confirm.

Tap an item for why it is there, what it was worked out from, and whether it is a fact or an estimate. **Dismiss** keeps it away
unless the facts behind it change. "Earlier" lists what was settled or dismissed, with **Bring back**.

## The timeline

"Coming up" puts appointments, payments, pay, reminders and client dates in one list, with filters. Payments that are predictions say "about".

## Rules: "when this happens, tell me"

Settings, **Automations**. Or ask: "tell me when Netflix charges me more than $20", "every Friday at 4 remind me to back up".

- **When:** a time, payday, a charge, a low balance, an email from someone, or some hours before a calendar event.
- **Then:** send you a message, or write a brief. That is the whole list. No rule can pay, send, delete or run code.
- Up to 20 rules. Each thing sets a rule off once, and a rule that fires more than 5 times in a day goes quiet until tomorrow.
- A rule you ask for in Ask is made at once, with Undo, unless you switch "Reminders, rules and notes" off under "Do it straight away".

## Clients

A booked client has a stage (planning, production, editing, review, delivered, done) and an optional **Promised by** date, which joins the timeline and the list.

## Notes that end

"I'm on a tight budget until March" can carry an end date. After it, the note stays listed but is no longer used. You can also pause a whole kind of note.

## Checking it

`npm run test:attention`, `npm run test:automations`, and `npm run check:live` (the real server and dashboard in a browser, on made-up data).

## Limits

- Follow-up promises are found by wording in emails Opus drafted and you sent, so some are missed.
- A receipt in your mail is not matched to the exact bank purchase. That would mean keeping receipt contents, which Opus doesn't.
- "Possible double charge" is a prompt to look, not a finding.
