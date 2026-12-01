# Embedded assets — deploy unblock (prepared 30 Nov 2026, evening; live 1 Dec 2026)

## The blocker
The GitHub push tool only accepts UTF-8 text files, so the binary PNGs
in `frontend/public/assets/` could not be pushed to
`Krusherk/battleshipz`. A Vercel deploy from Git would therefore ship
broken ship/header images. Vercel's API is also 403 on team scope
`krusherks-projects`, so the API deploy route is blocked too — the
dashboard deploy was used instead (Jake supplied the identity code
from kqowiy25@gmail.com), and the site is live at
https://battleshipz.vercel.app with Deployment Protection OFF.

## The workaround (pushed 1 Dec 2026, commit be8d5b5)
The PNGs actually referenced by the code are embedded as base64
data URIs in `frontend/src/assets/images.ts`:
- ships: topview-1, topview-1-h, topview-2, topview-2-h, topview-blown,
  topview-blown-h, galleon-grey (help panel)
- background: header.png, sea-tile.png (sea tile is inlined in
  `styles.css` as a data URI, ~13 KB)

Before embedding, the PNGs were resized with PIL (long side max 640px,
header 900px) — no visible loss at board size, where a ship is ~270px
long. Optimised total: 1.76 MB PNG, ~2.35 MB as base64.

## 10-pass fix (1 Dec 2026, tap targets + iOS board) — pushed as well
Two more picture assets, cut from the generated header art, embedded
in `images.ts` (11 images total, ~2.56 MB as base64):
- `homeBtn` / `helpBtn` — the header's home / "?" corner medallions,
  cropped from `header.png` (260px, quarter-circle mask, transparent
  outside the arc) and rendered as `<img>` inside real `<button>`
  elements. The old version was a transparent hotspot over the baked
  icon: technically clickable, but invisible with no press feedback,
  and Home did nothing on the landing screen.
- Same push also: Play Demo is now a real rope button that starts a
  demo game in one tap (was a small text link that only flipped a
  hidden mode flag), Home closes the help panel, and `.sea-grid`
  has `width: 100%` — iOS Safari sized the aspect-ratio grid from its
  height (~150px) instead of stretching it, so the board rendered
  ~1/3 wide on Jake's phone.

## 11-pass fix (1 Dec 2026, game logic visibility) — pushed as well
- HUD sunk counts were showing the raw bitmask, not a count
  ("Enemy sunk 5/3"): the contract stores sunk as a bitmask over the
  3 ships. `countSunk()` in `lib/game.ts` now counts the bits.
- Sunk enemy ships now appear as burning wrecks on the Enemy Sea as
  soon as they sink (`sunkShipCells()` + Board `sunkShips` prop):
  zones are public row bands (ship s in rows 2s–2s+1, one ship per
  zone), so every hit in a sunk ship's zone belongs to that ship —
  the wreck shows without the contract revealing live fleet positions.
- Captain's Log (`Log` from Panels, was built but never rendered)
  now sits under the board, so the bot's moves are visible in plain
  words ("Bot fired at 1, 6, 24 — 1 hit(s)."), plus an explainer
  line that the enemy fleet is hidden by design and How to Play
  step 4. Demo bot move slowed 700ms → 1200ms so "Bot is firing…"
  is readable. Fire Salvo is disabled until exactly 3 cells are
  picked (was enabled with 1–2 and threw on tap).

## 12-pass fix (1 Dec 2026, auto-show your fleet) — pushed as well
- After a salvo resolves and the bot has fired back, the board now
  flips to Your Fleet on its own (`handleFireSalvo` in `App.tsx`),
  so the player sees the bot's attack without tapping over. They tap
  Enemy Sea again to fire the next salvo. A failed salvo stays on
  the Enemy Sea so it can be retried.

## 13-pass fix (1 Dec 2026, bot replay + auto-return)
- The bot's reply is no longer just a finished result: `fireSalvo`
  now returns the bot's 3 targets (`game.ts`, live + demo), and
  `handleFireSalvo` replays them on Your Fleet one by one — the
  incoming cell shows a cannonball, then its hit burst or miss dot
  lands (unlanded shots are hidden from the board until their turn).
  After the third shot lands it flips back to the Enemy Sea on its
  own, ready for the next salvo. HUD says "Bot is firing at your
  fleet — watch the shots land!" during the replay.

## 14-pass — homepage title screen (1 Dec 2026, IMG_2276.jpeg)
- New first screen: the title screen is ONE generated picture
  (`homeScene`, `public/assets/generated/homepage-title.jpg`,
  1600px source, 1200px / 82-quality JPEG embedded, ~457 KB data
  URI) — the "Battle At Sea" logo is drawn in the image itself
  (chunky wooden bubble letters, cream outline, gold "At",
  letters bouncing at different heights, skull flag above), plus
  the two galleons, smoke, cannonballs, skull watermark, wood frame
  with gold rope. A typed font could not match the reference
  logo, so the logo is an asset, not text. Only the buttons are
  real UI: Start Battle (RopeButton) and How to Play.
- Motion is CSS only: the poster slowly zooms, the Start button
  glows; all off under prefers-reduced-motion.
- Flow: homepage first → Start Battle → game screen (Connect Wallet
  / Play Demo). Home button returns to the title screen (resets the
  game). How to Play opens the help panel from the homepage too.
- Layout: the buttons sit below the poster on the wood on every
  screen size, so the picture stays fully visible and the Start
  button never covers the galleons.
- NOTE: the first 14-pass push (5 files, incl. the earlier
  no-logo scene) was DECLINED by Jake at the approval card on
  1 Dec 2026 — nothing from the homepage went live. The live site
  still opens straight into the game. Re-push only when he approves
  the new title art.

Do NOT include `frontend/public/assets/` PNGs in the push — they will be
rejected, and the deployed site no longer needs them.
