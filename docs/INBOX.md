# Replies, new emails and your calendar

## Replies that write themselves
Opus sorts your inbox, decides which emails need an answer, reads the thread, and writes a reply in your voice. You get a notification, open it, change anything you like and press **Send**. You have 10 seconds to **Undo**. Nothing is sent before that.

## Telling people from mailing lists
Opus works out who needs a reply without being told:
- an unsubscribe link or a no-reply address, from someone you have never written to: a mailing list, skipped without a model call
- someone you have written to before: treated as a person, never skipped automatically
- three emails from a sender, none needing a reply, and you never wrote back: learned as a list
- you dismiss two reply drafts for a sender: learned as a list
- you tap **No reply needed, and never draft one for this sender**: final, Opus never overrules it

Everything it learned is listed in Settings, Connections, under "Who Opus won't write replies to", with a button to put any of them back. Writing to someone flips them back to a person.

## Emailing from chat
Say "email bla@example.com about my admission fee and how it isn't what I was told". Opus writes the draft with what you told it (and looks up an address from your mail if you gave only a name). Anything it does not know becomes a `[CONFIRM: ...]` note, which blocks Send until you replace it. If it read your mail or the web while writing, the draft says so, so you check the recipient and every line.

## Sending is guarded
- Only `src/send.ts` can send, and only the Send button reaches it. The model has no tool that sends. `npm run safety` fails the build if that ever changes.
- What goes out is exactly what was on your screen. If the draft changed since you opened it, nothing is sent.
- It refuses an empty recipient or message, a recipient with a line break in it (a hidden Bcc), and any leftover `[CONFIRM: ...]`.
- 10 second countdown with Undo. A restart cancels any countdown, so nothing goes out unwatched.
- At most 20 emails a day.
- If Gmail fails, the draft goes back to your list and you are told.

## Open in Gmail
Every draft has an **Open in Gmail** button. What is on your screen is saved to the Gmail draft first, so you find the same words there.

| Where you are | What opens |
|---|---|
| iPhone, a reply | The conversation in the Gmail app. The draft is at the end of it |
| iPhone, a new email | A filled-in copy in the Gmail app, ready to send. The spare stays in your Gmail drafts |
| Computer | The draft itself on the Gmail website |

- **Google does not document the links into its app**, so an update to Gmail could break them. If a conversation does not open, the line under the button opens a filled-in new email instead, which is not part of the conversation.
- **The two stay the same.** Words you change in Gmail come back into Opus, and the other way round. Changed in both: the newer one wins.
- **Sent from Gmail:** Opus takes it off your list, and never sends it a second time. It looks when you come back to the app, when you open a draft, before every send, and after each mail check.
- **Deleted in Gmail:** Opus keeps its copy until you dismiss it.
- **An attachment or a Cc** added in Gmail means it can only be sent from Gmail, so nothing is left out.
- `src/gmailsync.ts` does this with the permissions Opus already has. It can write a draft, never send or delete one, and the model cannot reach it. `npm run safety` checks both.

## Calendar
"Put dinner with Sam on Friday at 7" adds the event to your Google Calendar straight away, with Undo. You can also tell Opus to move, rename or remove an event it made (they carry a private marker). It never edits or deletes anything else on your calendar.

**One-time step:** the calendar permission is new, so run the sign-in once more on the server and allow calendar access: `cd ~/Opus/agent && npm run auth`, paste the address back as before, put the new `GOOGLE_REFRESH_TOKEN` in `.env`, `npm run protect` if you seal it, then restart. Until you do, Opus falls back to a calendar file and tells you how to fix it.

Tests: `npm run test:senders`, `npm run test:drafts`, `npm run test:gmailsync`, `npm run test:autoapply`.
