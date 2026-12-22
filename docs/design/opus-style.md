# Opus style (current): Blood orange

Near-black with one light in it. Dark is the default; the bright version is the same design on blood orange paper. Earlier looks are in `archive/`.

## Changing the colours
Every colour is in **`dashboard/src/theme.css`**, once, as `light-dark(bright, dark)`. Change it there, then:

```bash
cd dashboard && npm run check:colour
```

It measures every text and background pair in both themes (small text needs 4.5 to 1) and is part of every build, so an unreadable colour cannot ship.
The logo files, app icons and launch screens are pictures, so they need `node scripts/make-logo.mjs && node scripts/make-icons.mjs` after a change to `COLOURS` in `make-logo.mjs`.
The same near-black also appears in `index.html`, `public/manifest.webmanifest` and `scripts/make-icons.mjs`, because the phone reads those before any CSS.

## Rules
- **One thing is lit.** On near-black, orange is the light: what you press, and the line that matters. Never a decoration.
- **Blood red is a surface, never text.** There is one red card on Today, and it is the first thing to do.
- **Yellow means a detail is missing.** Coral and green are only for money and safety.
- **Small facts look like code:** dates, amounts and states in Geist Mono, coloured by `components/Code.tsx`. `//` starts a side note, `>` starts something you asked, `?` is a line that needs you and `+` is one you filled in. Sentences stay in normal type.
- **Say it big, once.** One headline or figure per screen in Bricolage Grotesque 800. Long ones step down a size.
- **Never make up a detail.** The questions in a reply are the notes Opus left in it. A giant "Yes." only appears when the answer really starts with one.
- **Projections look like projections:** separate blocks for the month ahead, dotted lines beyond it.
- **Phone first at 440px.** Drawers fill the screen, the X stays in reach, tap targets are 44px, inputs 16px.
- Motion is short and stops under "reduce motion".

## Type
Titles and figures use Bricolage Grotesque, text uses Geist, small facts use Geist Mono. All three are served by Opus (`dashboard/src/fonts`, SIL Open Font License), so no page asks an outside site for anything.

## The mark: a snake and a half note
The o is an ouroboros, a snake closing on its own tail. The p is a half note looped through it: over the ring above the middle, behind it
below. Together they read "Op.", the way a composer numbers a work. The snake is the text colour and the note is the accent, so the mark follows the theme.

![The mark, in full and at 190, 64, 32 and 16 pixels](screens/logo-snake.png)

- **What it says:** ORIGO (Latin, beginning) at the head, ΕΝ ΤΟ ΠΑΝ (Greek, "the all is one", the motto written inside the ouroboros in an old
  Greek alchemy manuscript) along the bottom, FINIS (Latin, end) at the tail. The word opus is not on the snake: the mark already spells it.
- **Two weights.** *Full* has the inscription and the belly line, for about 90px and up. *Small* is plain and a little heavier, for the menu, the
  browser tab and the phone icon, where lettering would blur.
- **One line, one width.** The p is a single stroke. The "us" beside it is Bricolage Grotesque 800, standing on the same two lines as the p's loop.
- **It is generated, not hand-drawn.** `dashboard/scripts/mark/draw.py` draws everything once and writes `shapes.json`. The numbers to play with are
  at the top. Python is only needed to change the drawing, never to build Opus.

```bash
cd dashboard/scripts/mark && pip install -r requirements.txt && python draw.py
cd ../.. && node scripts/make-logo.mjs && node scripts/make-icons.mjs && npm run check:logo && npm run check:opening
```

- **Files written from it:** `public/logo.svg`, `public/favicon.svg`, `src/components/markPaths.ts`, `src/opening/shapes.ts`, the icons and the launch
  screens. Don't edit those by hand: `npm run check:logo` fails if one is out of date, missing or the wrong size.
- **In the app:** `components/Mark.tsx` has the mark (`<Mark />`, `<Mark full />`) and the whole word (`<Word />`, on the sign-in screen).

## The opening
![The opening: the chase, the ring, scales, signs, words, the voice, the note, the word](screens/opening.png)

A snake chases a light, misses, and closes on its own tail. The light goes round three times and the skin behind it changes: scales, signs, words.
The ring says a long "o", the sound runs on into the half note, and the light passes under "us" and becomes the full stop.

- **Two lengths:** the whole film (about ten seconds) the first time Opus opens on a device, then a version of about three and a half. A tap or any key skips it.
  Search, "Play the opening again" shows the whole film whenever you like.
- **Quiet on purpose.** One slow camera move, one path for the light, nothing shakes or flashes. Under "reduce motion" it is one still picture.
- **One start.** The iPhone launch screen and the loading screen show only the light, exactly where the film picks it up.
- **It never keeps you out.** If the browser can't draw it, or anything in it fails, it steps aside.
- `src/opening/film.ts` draws any moment from the time alone; `src/opening/Opening.tsx` plays it. The beats are the `T` table at the top of `film.ts`.

## Screens
| Today | Money | Reply | Ask | Bright |
|---|---|---|---|---|
| ![Today](screens/op-mobile.png) | ![Money](screens/op-money.png) | ![Reply](screens/op-reply.png) | ![Ask](screens/op-ask.png) | ![Bright](screens/op-light.png) |

Desktop: ![Today on a desktop](screens/op-today.png)
![Subscriptions on a desktop](screens/op-subscriptions.png)

## Where it lives
`dashboard/src/theme.css` holds the colours, `ui.css` the type and shared pieces, `styles.css` page and form rules.
