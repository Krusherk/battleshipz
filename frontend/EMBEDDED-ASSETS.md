# Embedded assets — deploy unblock (prepared 30 Nov 2026, evening)

## The blocker
The GitHub push tool only accepts UTF-8 text files, so the 9 binary PNGs
in `frontend/public/assets/` (~7.8 MB) could not be pushed to
`Krusherk/battleshipz`. A Vercel deploy from Git would therefore ship
broken ship/header images. Vercel's API is also 403 on team scope
`krusherks-projects`, so the API deploy route is blocked too (dashboard
deploy worked for Adunni, with Jake supplying sign-in codes from
kqowiy25@gmail.com).

## The workaround (done locally, NOT yet pushed)
The 9 PNGs actually referenced by the code are now embedded as base64
data URIs in `frontend/src/assets/images.ts`:
- ships: topview-1, topview-1-h, topview-2, topview-2-h, topview-blown,
  topview-blown-h, galleon-grey (help panel)
- background: header.png, sea-tile.png (sea tile is inlined in
  `styles.css` as a data URI, ~13 KB)

Before embedding, the PNGs were resized with PIL (long side max 640px,
header 900px) — no visible loss at board size, where a ship is ~270px
long. Optimised total: 1.76 MB PNG, ~2.35 MB as base64.

## Files changed (push these 5, nothing else)
- `frontend/src/assets/images.ts` (new, 2.35 MB text)
- `frontend/src/components/Ship.tsx`
- `frontend/src/components/Header.tsx`
- `frontend/src/App.tsx`
- `frontend/src/styles.css`

Do NOT include `frontend/public/assets/` PNGs in the push — they will be
rejected, and the deployed site no longer needs them.

## Verification (30 Nov 2026 evening)
- `npm run build` passes (tsc + vite, 6.6s).
- `dist/` contains NO references to `/assets/ships` or
  `/assets/background` — the JS/CSS bundles are self-contained.
  Bundle: `index-*.js` 3.29 MB (gzip 1.97 MB, includes the embedded
  images), CSS 35 KB.
- Optimised ship / burning-wreck / header images visually checked —
  intact after resize.

## Remaining steps (need Jake)
1. Approve + push the 5 files above to GitHub (commit on main).
2. Deploy to Vercel via the dashboard (API is 403 on team scope):
   import `Krusherk/battleshipz`, root `frontend/`, Vite,
   `npm run build`, no env vars. Vercel sign-in / identity codes go to
   kqowiy25@gmail.com — Jake supplies them in chat, as with Adunni.
3. Verify the live URL loads publicly (no Vercel login gate) and the
   demo game plays with ships visible.
