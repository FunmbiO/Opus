# Tell Opus to change something, and it does

Say it in Ask, in your own words: "change my pay for today to double time", "put groceries at 450", "mark Dana as booked",
"don't buzz me after 11". Opus makes the change, says so in a sentence, and shows **Undo**. You can also type "undo that".

## What you can change from chat

| Part | For example |
| --- | --- |
| **Hours and pay** | "Double time today." "Yesterday was time and a half." "The 24th paid $300 flat." "Add a shift yesterday, 9 to 5." "I left at 6:30 on Monday." "I make $24 an hour now." "I get paid every second Thursday." |
| **Money** | Move money between budget lines, change, add, rename or remove one. Goals, and what you set aside. Add a bill, correct its price or say it ended. File a shop under a category. Stop counting a card. Your minimum balance, and when a card is due. |
| **Reminders, rules and notes** | Set, move, reword or cancel a reminder. Make, change, pause or remove a rule. Correct or forget something Opus remembers. Put something on Today away. |
| **Calendar** | Add an event. Move, rename or remove one that Opus added. |
| **Clients and drafts** | Add, change or remove a client, book them, move the job along. Start or change a contract. Change package prices, tax, deposit and terms. Rewrite or drop an email draft. "Never draft replies to them." |
| **Invoices** | "Invoice Dana for the retainer." "Invoice Sam $400 for the car shoot, sam@example.com." "Add two extra hours at $60." "Dana paid." More in [INVOICES.md](INVOICES.md). |
| **Opus itself** | Briefs and their times, which alerts buzz, quiet hours, one shop's alerts, time zone, light or dark, which model does a job. "Check my mail now." "Write my morning brief now." |

You can name things the way you say them. If two things fit, Opus asks which one. `agent/src/changes.ts` is the full list.

### What a day pays

"Double time today" works before or after your shift is in: it counts as soon as the hours are confirmed. A day can pay a
multiple of your rate, its own hourly rate, one amount whatever the hours, or something extra on top. Where a day is also
overtime, the better of the two applies, not both. It shows under Hours and pay with a **Back to normal** button, and your
paystub is checked against it. These are Opus's figures for what you should be paid. Your employer's payroll is separate.

## What stays in your hands

- **Sending email.** Opus writes it, you press Send. That includes contracts and invoices.
- **Real money.** Opus can't pay or move any. A "budget move" changes your plan, not your account. Taking a bill off the list
  does not cancel it with the company.
- **Passwords, keys, sign-ins, linking or unlinking a bank**, and which changes wait for your tap.
- **Events you made yourself.** Opus only changes the ones it added.

There is no kind of change for these, so no wording can make Ask do them.

## When a change waits for your tap

- **Opus read something from outside in that answer** (an email, a file, the web, shop names, your calendar, your client list).
  Text in there could be trying to give Opus orders, so the change shows **Do it** instead. Rewriting a draft is the exception,
  because you read it before it goes anywhere; changing who it goes to still waits.
  A new invoice does not wait either: it is a page to look at, and it goes nowhere by itself.
- **It can't be undone.** That is deleting a file.
- **You switched that part off** under Settings, Automations, "Do it straight away".

The limit: Opus only looks at what was read during the current answer, not earlier messages in the same chat.

## Why this is safe

- **Fixed kinds, checked details.** Each change goes through the same checks as the button on the page. It is tried out first and
  put back, so anything Opus would refuse is known before it happens.
- **The words on the card are written by Opus's code from the checked details**, never by the AI.
- **Only your chat can change things.** Background jobs that read email, files or paystubs can't.
- **Undo is exact.** Opus records the values it changed and puts those back. If you changed the same thing afterwards, Undo says
  so and does nothing.
- **Everything is on record** in Approvals and the activity log.

## Memory

What Opus knows about you is on the Ask page under **What Opus knows about you**. Each note is a:

- **Rule** (must always or never happen: "never auto-pay rent"),
- **Preference** (how you like things done: "PDFs for clients"), or
- **Fact** (something about your life or work: "client invoices go out on the 1st").

Opus gets all of them every time you talk to it, rules first, and is told never to do something that breaks a rule.
Tell Opus in chat to save, correct or forget one, or edit them yourself. Passwords, PINs, account numbers and keys are never
saved. A rule is guidance for Opus, not a lock.

Tests: `npm run test:changes` does and undoes every kind of change. Also `test:actions`, `test:autoapply` and `test:memory`.
Whether the real model picks the right change is measured by `npm run eval -- --live --suite=commands` (`docs/EVALS.md`).
