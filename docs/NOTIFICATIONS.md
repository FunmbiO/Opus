# Notifications

Opus tells you things in two places, and both are always in sync:

- **The bell** inside Opus. Every alert is kept here with an unread count, so nothing is lost if a push is missed.
- **Push alerts on your phone**, like any other app. Optional, per device.

Telegram still works as a backup (see the end).

## Turn on phone alerts (iPhone)
1. Open Opus from its **Home Screen icon**, not from a Safari tab. (Alerts only work from the installed app. You need iOS 16.4 or newer. See [PHONE.md](PHONE.md) to add it.)
2. Tap the **bell**, scroll to **Phone alerts**, tap **Turn on for this device**, and allow notifications.
3. Tap **Send a test**. It should arrive in a few seconds.

Your phone gets alerts even when Tailscale is off, because they come through Apple's push service. Tapping one opens Opus, and that part does need Tailscale, because Opus is private.

Android and desktop Chrome, Edge and Firefox work the same way (no Home Screen step needed).

## What you get alerts about
| Kind | Examples | Opens |
|---|---|---|
| Needs your decision | Draft ready, an item in the approval queue, cancellation steps ready | Approvals or Today |
| Clients | New website or email inquiry, contract sent | Clients |
| Money | A card charge over `BANK_ALERT_OVER`, spend-target warnings | Budget or Today |
| Security | Ten wrong sign-in tries | Activity |
| Opus itself | Google refused the saved sign-in or a permission (once per problem, resolved automatically when fixed) | Activity |

New inquiries, security and expired-login alerts are **urgent**: they ignore quiet hours. Security alerts cannot be switched off.

## Money alerts: Opus decides what matters
Everything to do with money is saved in the bell: every purchase, deposit and refund, your paycheque landing, payday, bills coming up, price changes, budget lines filling up, and a bank that needs you to sign in. **Opus decides which of them are worth buzzing your phone.** Each one is marked:

| Level | Meaning | Example |
|---|---|---|
| Urgent | Buzzes now, even in quiet hours | A likely double charge, pay that is late |
| Notify | A normal push | Your paycheque landed, a first visit to a shop, a purchase 3 times your usual, a bill due tomorrow, a budget line over |
| Quiet | Kept in the bell, already read, no buzz | Your usual coffee at the usual place |

Every alert shows its reason in one line ("First time here, and 4 times your usual purchase"), so you can see why it did or didn't buzz.

**Who decides** (in this order):
1. **You, per shop.** Tap **Adjust** under any money alert, then "Never alert for this shop" or "Always alert for this shop". Your word beats everything below. Remove it any time under "Shops you told Opus about".
2. **Your mode** (bell, Money alerts): *Let Opus decide* (default), *Everything*, or *Only big ones* (at or above the amount you set; starts at `BANK_ALERT_OVER`, $200).
3. **Opus's judgement.** In *Let Opus decide*, routine purchases (a familiar shop, a normal amount) are quiet without asking anyone. The rest go to a small model (Haiku, in one batch per sync, about a tenth of a cent) that picks a level and a reason.

**Safety rails on the AI**
- It can only choose urgent, notify or quiet, plus a short reason. It cannot do anything else.
- The text on your phone is built by code from the numbers, never written by the model. Shop names reach the model only as data and a hostile name cannot change a level.
- Safety floor: a likely double charge, a fee, a large purchase, going over a budget line, late pay and a bank needing sign-in always notify. The model can raise them, never lower them. (Only your own per-shop "never" overrides a floor.)
- If the model is down or you've hit your monthly API limit, plain rules decide, so you never miss an alert.
- You can switch off spending, money coming in, bills, or budget alerts separately. Problems with your pay or bank connection are not silenced by those switches.

The first load of a newly linked bank raises no alerts. A pending charge that later posts is announced once.

## Settings (in the bell)
- **What to alert me about**: switch each kind on or off. A switched-off kind still lands in the bell, already marked read, so it never adds to the badge.
- **Quiet hours**: for example 22:00 to 07:00 in your time zone. Normal alerts wait in the bell; urgent ones come through.
- **Hide details on the lock screen**: pushes say "Client update" or "Spending alert" instead of names, shops and amounts. Open Opus to read them. This also applies to Telegram.

A burst is limited to ten pushes in ten minutes (urgent ones are exempt), so a run of card charges cannot buzz you ten times. Every one is still in the bell.

The number on the Home Screen icon is the unread count. It clears when you read them.

## How it works (short)
- Opus makes its own VAPID key pair the first time. The private half is sealed with the same master key as your other secrets and never leaves the server. The public half is served to your signed-in devices.
- When you turn alerts on, your phone gives Opus an address on Apple's (or Google's, or Mozilla's) push service. Opus stores that address and two keys. It learns nothing else about the phone.
- Messages are end-to-end encrypted to your device. Apple or Google only sees that something was sent.
- Opus will only ever send to real push services (Apple, Google, Mozilla, Microsoft) over https. An address pointing anywhere else is refused, so nobody can use this to make your server call an internal address.
- A device the push service says is gone is forgotten automatically. At most 10 devices are kept.

## Settings you can change
| Setting | Where | Default |
|---|---|---|
| `VAPID_SUBJECT` | `.env`, optional: a `mailto:` or `https:` address push services can contact | the project's GitHub page |
| `BANK_ALERT_OVER` | `.env`: card charges at or above this send an alert (0 turns it off) | 200 |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | `.env`, optional backup channel | off |

## Telegram (optional backup)
If you set the two Telegram values, Opus sends a Telegram message whenever no phone accepted the push (none set up, or all unreachable). Your hide-details and mute choices apply to Telegram too.

## If it doesn't work
- **No "Turn on" button, or it says to add Opus to your Home Screen**: open Opus from the Home Screen icon.
- **"Notifications are blocked"**: iPhone Settings, Notifications, Opus, Allow. If Opus is missing, delete the Home Screen icon, add it again, then retry.
- **Test says no phone has alerts on**: turn it on from the phone itself. Each device does it separately.
- **Test arrives in the bell but not the phone**: check that the Opus container can reach the internet (`docker compose logs opus | grep push`). A line like `a device did not take it (403)` means the push service refused it: turn alerts off and on again on the phone.
- **Nothing at night**: quiet hours. Urgent alerts still come through.

## What was and was not tested
Tested by `npm run test:notify` (inbox, preferences, quiet hours, burst limit, hide-details, cleanup of dead devices, refusal of non-push addresses, the live API) and `npm run check:sw` (the service worker's handling of pushes and taps). Each protection was broken on purpose to confirm the tests notice.

**Money alerts** are covered by `npm run test:money` (levels, safety floors, your rules, a hostile shop name, model down, API limit, payday, budget lines, a real sync). **Not tested**: how well the real model judges your real spending. That depends on your data, so expect to tune with Adjust for the first week or two. Also not tested: a real push through Apple's or Google's servers to a real iPhone. That needs your phone and your server. Please run the three steps above after deploying and tell me what you see.
