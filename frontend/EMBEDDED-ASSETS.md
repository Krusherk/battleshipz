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

Do NOT include `frontend/public/assets/` PNGs in the push — they will be
rejected, and the deployed site no longer needs them.
