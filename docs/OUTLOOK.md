# Financial outlook

Opus looks ahead, not just back. From your real balances it works out how the next weeks look, when money gets tight, what is free to spend, and when a bigger purchase fits. It tells you when that changes, and tells you again when it has passed.

Everything here is plain code on whole cents (`agent/src/outlook.ts`). The model never does the arithmetic: in Ask and the briefs it only explains figures the code worked out. Opus is read only at the bank. It never moves money or pays anything.

## What you see

**One card on Today** (and at the top of Budget) when a bank is linked:

- **Status**: Comfortable, Stable, Tightening, Tight or At risk, with the reasons under Details.
- **Free to spend today**: what you could spend as a one-off today and still keep chequing at or above your minimum for the next 30 days, with your usual everyday spending counted.
- **After next pay**: the same figure from your next payday.
- **Lowest ahead**: the lowest projected chequing balance in 30 days, and the day.
- **One recommendation** and the **best window for bigger purchases**.
- **Due in the next two weeks**: each payment with the account it comes from ("Charged to Visa •••• 4821", "From Chequing •••• 0377").
- **Test a purchase**: amount, account and date. It shows the lowest balance before and after, whether you stay above your minimum, and a better date if not. It never says a purchase is affordable for certain, and never suggests borrowing.
- **Details**: reasons, 7/14/30/rest-of-month/next-month/90-day figures, each account, confidence, and settings.

Without a linked bank, Today keeps the older Payday, Spending and Saving cards.

## How the status is decided

| Status | When |
| --- | --- |
| At risk | Chequing is below zero now, scheduled payments alone take it below zero within 30 days, or your usual spending takes it below zero within 7 days |
| Tight | With your usual spending, chequing drops below your minimum within 14 days |
| Tightening | It drops below your minimum within 30 days |
| Stable | It stays above, but by less than two weeks of your usual spending (at least $200) |
| Comfortable | It stays well above |

Your minimum is set under Details, settings ("Keep at least this much in chequing"). Until you set one, zero is used.

## What counts, and what does not

- **Spending money is chequing only.** Savings is set aside. Available credit is never spending money; it is shown separately.
- **Card balances** you owe today are paid from chequing on the card's due date. Opus cannot see statements (that needs Plaid's Liabilities product, which is not enabled), so it assumes the **full balance** is paid: from the day of your last card payment when it has one ("estimated from past payments"), else 21 days from today ("assumed"). Set the real due day, paying account and usual amount under Details, settings.
- **No double counting.** A card payment is a cash movement, not new spending. New charges from today on (subscriptions, everyday spending) are counted the day they happen, even on a card, which is earlier than the cash really leaves. Only today's balance owed is scheduled as a card payment, so nothing appears twice.
- **Pay** comes from your pay schedule. A payday that passed without a deposit is left out until it lands, and confidence drops.
- **Subscriptions and bills** come from the subscription list, repeated weekly, monthly or yearly. One already charged in the last few days moves to its next date.
- **Savings commitments** (saving lines and goal plans) are set aside on the first payday of each month.
- **Everyday spending** is your average per day over the last 60 days, without bills, subscriptions, transfers, income and one-off purchases (any single purchase over $250 or 20% of the period). With under 14 days of history it uses your planned spending lines instead.

## Which account pays what

For each subscription Opus says which account it comes from, and how it knows:

- **confirmed**: you set it, or the last two charges at that price came from the same account
- **historical**: the last charge Opus saw came from there
- **predicted**: that shop has charged the account before, but not at this price yet
- **unknown**: no evidence. Opus does not guess; the payment is counted against chequing and the card says "Account not known yet".

Only the last four digits Plaid gives are ever shown. Opus never has full account numbers.

## Confidence

High unless something lowers it: balances older than two days, no known pay, a late paycheque, an assumed card due date, or under 30 days of spending history. The reasons are listed under Details.

## Notifications

Checked after every bank sync and every 15 minutes, by code:

- **Getting worse** notifies once: Tightening quietly (saved to the bell, no buzz), Tight as important, At risk as urgent.
- **A big recent purchase** that made things worse is named: "Your recent $350 purchase at Best Buy has made the next seven days tighter…"
- **No repeats.** The same problem is said again only if it gets materially worse (the low point moves 3+ days earlier, or drops by $100 or 10%) after 24 hours, or escalates to At risk.
- **Resolved.** When things recover to Stable or Comfortable, the earlier alerts are marked resolved (folded away in the bell) with one quiet note.
- Turning off **Budget** alerts in the bell silences everything except At risk.

## Briefs

The morning brief opens with the outlook, then "Due this week" with accounts, then spending guidance, savings and changes, each only when there is something to say. An outlook unchanged since yesterday gets one line. The weekly review adds the week ahead.

## Ask

Ask has two read-only tools: `outlook_summary` (the figures above) and `simulate_purchase`. "Can I afford a $600 bike this week?" and "When is the best time to buy a laptop?" use them.

## Checking it

- `npm run test:outlook`: nine scenarios (comfortable, tight, clustered subscriptions, a large purchase before payments, late pay, a big card payment, a high-expense month, a short-term shortage, reserved savings), the purchase simulator, and reading the database. Every expected figure was worked out by hand first; the arithmetic is in the comments.
- `npm run test:outlook-notify`: once per problem, cooldown, escalation, the purchase message, resolution, settings, two checks at once.
- `npm run outlook:demo`: prints the outlook for the demo bank.
- `npm run check:outlook` (dashboard, with `npx vite --mode demo --port 5173` running): the card at 440px, 375px and desktop.

## Late pay and the long view

- **My pay is late** (Money, What if): what 2 days, a week or two weeks would do, and which payments fall in the gap.
- **90 days and 1 year** on the chart. The further out, the rougher: past 90 days it is monthly pay, known bills and your average spending carried forward. Estimates are always drawn dotted.
- A purchase check also compares the price with what you set aside for savings goals.

## Limits

- No statement data: card due dates and amounts are estimates unless you set them.
- Bills that are not in the subscription list are only counted through your everyday-spending average.
- Pay that varies a lot (tips, irregular shifts) makes the forecast less precise; the pay figure is your schedule's amount or the last deposit.
- Pending transactions are taken from the bank's available balance. If a bank sends no available balance, Opus subtracts pending charges from the current balance itself.
