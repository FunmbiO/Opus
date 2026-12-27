# Hours and pay

Opus can count the hours you work from your phone, work out what you should be paid for each pay period, read your
paystub from your email, and tell you if the paystub or the deposit does not match.

It lives on the **Budget** page, in the **Hours and pay** card.

```
iPhone (OwnTracks)  ->  arrived / left  ->  shifts you confirm  ->  hours x rate (+ overtime)  = what you should be paid
Email (locked PDF)  ->  hours, gross, net on the paystub                                         = what the paystub says
Bank deposit        ->  what landed                                                              = what you received
```

Opus compares the three and tells you the gap. It never says an employer made a mistake: it shows the working, and a gap
can be a missed shift, a late correction, a bonus or a deduction.

## What reaches Opus from your phone

Only two facts: **you arrived** at the circle named Work, and **you left**, each with a time. Your phone does the
location work. OwnTracks watches a circle you draw and reports crossing it. Opus **never receives, keeps or logs a
position**: any coordinates in a message are dropped before anything is stored, and a test fails if one ever reaches the
database, the state sent to the dashboard or the server log.

## Set it up

1. In Opus: **Budget, Hours and pay, Phone setup, Make my key.** Copy the key. It is shown once; Opus keeps only a
   fingerprint of it.
2. Install **OwnTracks** on your phone and allow location **Always**.
3. OwnTracks, **Settings, Connection**: Mode **HTTP**, URL `https://opus.<your-tailnet>.ts.net/api/owntracks`,
   Authentication on, Username `opus`, Password the key.
4. OwnTracks, **Regions**: add one named exactly **Work** (or whatever you set under Settings), centred on your workplace,
   100 to 150 metres wide. A larger circle misses fewer arrivals; a smaller one fires less by accident.
5. Keep **Tailscale** connected on the phone. OwnTracks queues messages while it cannot reach Opus and sends them when it
   can. Opus accepts a message up to seven days old.
6. Under **Settings** in the card, set your **hourly rate** (before tax) and, if you get overtime, the hours after which it
   starts. Defaults: overtime after 40 hours a week at 1.5 times.

If the key leaks, make a new one. The old one stops working at once.

## How a shift works

- Arriving opens a shift. Leaving closes it and Opus asks you: **Is this right?** Nothing counts toward your pay until you
  say yes. You can change the times, or say it was not work.
- Under 10 minutes is a drive-by, not a shift, and is dropped.
- Leaving and coming back within 15 minutes continues the same shift (GPS flicker, popping out to the car).
- If you never leave (phone off, no signal) the shift is still open after 16 hours. Opus asks when you left and does not
  guess.
- A day your phone missed: **Settings, Add a shift by hand.**
- Breaks are not subtracted, as you asked. Your hours are the time inside the circle. If your employer rounds shifts
  (to 5, 6, 10 or 15 minutes) you can say so under Settings.

## What you should be paid

For each pay period Opus adds up your **confirmed** hours and multiplies by your rate. Overtime is worked out week by
week (Monday to Sunday), so a week that straddles two pay periods puts the overtime on the days that went over.
A day can pay something else: tell Ask "double time today", "Monday paid $300 flat" or "add $20 on top of today"
(`docs/ACTIONS.md`).

- The pay period comes from your pay schedule (the Payday card above it). The days between the end of the period and
  payday are **assumed to be 6** until a paystub tells Opus the real number. The Pay page says so while it is a guess. If the
  dates are off, tell Ask ("my pay period starts Sunday") or pick the day under Settings there. Your hours stay as they are;
  they are only counted in the right period.
- "After tax" is an **estimate**: your usual take-home share, learned from your last paystubs. It is only shown once a
  paystub has been read.

## Paystubs from your email

Your paystub PDF is locked with a password. This is the one place Opus keeps a password for you, because reading it
automatically needs one.

- You type it once under **Settings, Paystubs in your email**. It is **sealed** on your server with the same key that
  protects your bank token, never stored as typed.
- It is used in one place only: opening a paystub PDF. It is never sent to the AI, never written to the log, never part
  of the state the dashboard receives, and never shown again. **Remove it** at any time.
- Opus looks for new paystub emails every few hours (a PDF attachment mentioning pay stub, payslip, pay statement and the
  like). Set **Paystub emails come from** to narrow it to your employer.
- The AI reads the paystub text and reports six figures: pay date, period, hours, rate, gross, net. Every figure is
  checked afterwards (dates real and recent, net not above gross, nothing negative or enormous). Anything that does not
  add up is thrown away rather than trusted. The paystub text is treated as untrusted data and the model has no tool
  except recording those figures.
- Each paystub is read once. The same stub forwarded twice is one stub. Only the figures are kept, not the PDF.

## What Opus tells you

| When | What |
| --- | --- |
| You leave work | "You left Work. 9:02am to 5:31pm (8h 29m). Is that right?" |
| A shift never ended | "Your shift on Mar 4 never ended. When did you leave?" |
| Payday | "Payday today: about $1,300. Your 80h come to $1,600 before tax, about $1,300 after." |
| A paystub arrives and does not match | "Paystub for Feb 21 to Mar 6 is $160.00 less than your hours come to." with the reason |
| A paystub arrives and matches | A quiet note, no buzz |
| The deposit is not the paystub's net | "The deposit on Mar 13 was $70.00 less than your paystub's net of $1,170.00." |
| The paystub is locked and Opus has no password | One reminder to save it |

Small gaps are forgiven: under $5 or 1% of gross, and a quarter of an hour. These follow the same quiet hours, burst limit
and "hide details on the lock screen" settings as every other alert. You can also just ask: *"How many hours have I worked
and what should I be paid?"*

## What this cannot know

- It counts time inside the circle. If your paid hours differ (unpaid lunch, you clock in elsewhere, a shift on another site),
  the gap will show it and you decide what it means.
- Tips, bonuses, stat holidays, vacation pay and deductions that are not tax can all make a paystub differ from hours
  times rate. Opus names the gap; it cannot name the cause.
- iPhone location is only as reliable as iOS allows. OwnTracks needs location **Always**; if iOS pauses it, arrivals are
  late or missed. Confirming each shift is what keeps the numbers honest.

## For the record

- Tables: `shifts`, `paystubs`. Settings in `kv` (`work`), the OwnTracks key fingerprint (`work_tracker`) and the sealed
  paystub password (`stub_pw`).
- The OwnTracks endpoint is `POST /api/owntracks`. It has its own door: it needs the OwnTracks key, cannot read any state
  and cannot change anything but record arrive and leave. Your dashboard login does not work on it, and the key does not
  work anywhere else. Wrong keys count toward the same lock-out as wrong sign-ins.
- Tests: `npm run test:work` (19 groups, with real password-locked PDFs), plus a group in `npm run test:security`.
