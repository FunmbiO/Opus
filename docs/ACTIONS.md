# Ask can act (with your approval)

Ask used to answer from your data. Now it can also **propose changes**. Every change waits in the Approvals queue showing
exactly what will happen, and only your tap makes it happen.

## What it can propose

| Ask for | What approving does |
| --- | --- |
| "Remind me to call the bank on Friday at 9" | Sets a reminder. It comes as a notification when due, and shows on Today with a Cancel button. |
| "Move $50 from dining to groceries" | Takes $50 a month off one budget line and puts it on another (same kind of line). |
| "Make groceries $450 a month" | Changes one budget line's monthly amount. |
| "Add a $40 a month line for the gym" | Adds a budget line. |
| "Put the dentist on my calendar, Thursday 2pm" | Makes a calendar file (.ics) in Files. Open it on your phone and tap Add to Calendar. |

It cannot send email by itself (you press Send on a draft), pay anything, delete anything or cancel anything. There is no kind of change for those, so no wording
can make Ask do them. Email drafts are unchanged: Ask saves them in Gmail Drafts and you send them yourself, from Opus or from Gmail (`docs/INBOX.md`).

## Why this is safe

- **Fixed kinds, checked details.** A proposal is one of the five kinds above with details that are validated: real dates
  (not in the past, not years away), amounts above zero, budget lines that exist and are the same kind, enough money on the
  line you are moving from.
- **The preview is written by Opus code from the checked details**, never by the AI. If the AI words a reason to make
  something look harmless, the line that says what will happen still comes from the numbers.
- **Only your chat can propose.** Background jobs that read email, files or paystubs cannot queue a change, so text inside
  an email cannot talk Opus into one.
- **Checked again when you approve.** If you changed the budget while a suggestion waited (a line renamed, less money on it),
  approving says "Not done" and changes nothing.
- **Each change happens once.** Approving twice moves the money once. Not now does nothing.
- Up to 15 changes can wait at once, and the same proposal twice is one.

## Memory

What Opus knows about you is on the Ask page under **What Opus knows about you**. Each note is a:

- **Rule** (must always or never happen: "never auto-pay rent"),
- **Preference** (how you like things done: "PDFs for clients"), or
- **Fact** (something about your life or work: "Jaded invoices go out on the 1st").

Opus gets all of them every time you talk to it, rules first, and is told never to propose something that breaks a rule.
Tell Opus in chat to save one. When you correct one ("actually invoices go out on the 3rd") it updates that note instead of
adding a second. You can add, edit and delete notes yourself. Passwords, PINs, account numbers and keys are never saved.
A rule is guidance for Opus, not a lock: the approval queue is what stops anything from happening without you.

Tests: `npm run test:actions` and `npm run test:memory`.

## Doing it straight away

When you ask in your own words, reminders and calendar files are made at once and the reply shows **Undo**. Budget changes (move money, change or add a line) wait for **Do it** unless you turn them on under Activity, Do it straight away. If Opus read an email, a file, the web, a shop name or your calendar during that answer, everything waits for your tap. Limit: the guard only looks at what was read during the current answer, not earlier messages in the chat. Opus never sends email, pays or deletes. Undo only works while the thing is unchanged.
