# Confidential Battleship — Frontend

"Battle At Sea" pirate UI for the Zama Season 5 Confidential Battleship
(v2, 6×6, salvo vs Bot), wired to the live Sepolia contract.

- **Contract (Sepolia, v2):** [`0x1353584242De026069643e510C577C3f88A31BfC`](https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC) — verified on Etherscan (30 Nov 2026)
- **Contract docs:** `../docs/README.md`, `../docs/BUILD_REPORT.md`, `../docs/GAS.md`
- **Reference art:** `~/workspace/user/media_library/image/IMG_2248.jpeg`
  (recreated with original SVG/CSS assets — the reference image itself is
  not embedded in the UI)

## How to play

1. Connect a wallet (MetaMask) — the app switches you to Sepolia.
2. **Auto Deploy** — the contract places both fleets at random, in secret.
   One transaction per fleet, no decrypt wait (~24s live).
3. **Start**, then tap 3 squares on the Enemy Sea and press **Fire Salvo!**
   The contract checks the shots against the encrypted board and returns
   only 3 hit/miss bits. The bot fires back automatically.
4. First to 7 hits wins. **Reveal Boards** then shows both fleets.
5. No wallet? **Play Demo (no wallet)** on the start screen plays a full
   local game with the same UI and rules, no chain.

## Run locally

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # production build -> dist/
npm run preview  # serve the production build locally
```

## Deploy to Vercel (needs Jake's approval — not deployed yet)

```bash
cd frontend
vercel          # or import the repo in the Vercel dashboard, root: frontend/
```

No environment variables are needed: the contract address and the public
Sepolia RPC are in `src/lib/abi.ts`. No secrets live in this folder.

## Architecture

```
src/
├── App.tsx               # screens: Start / Play / Win+Reveal
├── styles.css            # wood + rope + parchment + sea (Pirata One / IM Fell English)
├── main.tsx              # React entry
├── components/
│   ├── Header.tsx        # parchment bar, skull flag, Battle At Sea logo
│   ├── Board.tsx         # 6x6 sea grid (A-F, 1-6), ships, hit/miss markers
│   ├── Ship.tsx          # SVG wooden galleons (length 2/3, h/v, red/skull variants)
│   └── Panels.tsx        # RopeButton, StatusBar, Captain's Log
└── lib/
    ├── abi.ts            # contract ABI + address + Sepolia config
    ├── fhe.ts            # relayer SDK: publicDecrypt (retry), userDecrypt, state polling
    └── game.ts           # useGame (live Sepolia) + useDemoGame (local, same interface)
```

Game flow (ported from `../scripts/smoke-sepolia-v2.ts`, which played a
full live game on this contract): connect → `createGame` → `deployFleet`
×2 → salvos (`fireSalvo` → public-decrypt 3 hit bits → `resolveSalvo`,
lazy `checkSunk`/`resolveSunk` after hitting salvos) → bot move
(targeted plaintext targets need no proof; hunt draws are decrypted,
3 distinct unfired cells picked, `botPickTargets` redraws on duplicates)
→ win at 7 hits → `revealBoards` + `confirmReveal`. Every slow step
shows a status banner with progress ("Deploying fleet…",
"Decrypting hit/miss…", "Bot is firing…") — never a dead screen.
Stale-RPC reads are handled by polling state until it reflects the last
transaction, and public-decrypt retries with backoff (relayer lag).

## Screenshots (taken 30 Nov 2026, local build, demo mode)

In `screenshots/`:

| File | Shows |
|---|---|
| `01-start-desktop.png` | Start screen, desktop |
| `01-start-mobile.png` | Start screen, mobile (390px) |
| `02-board-desktop.png` | Play: Your Fleet + Enemy Sea, desktop |
| `02a-board-your-fleet-desktop.png` | Play: Your Fleet board |
| `02-board-mobile.png` | Play: Enemy Sea, mobile |
| `03-firing-desktop.png` | Salvo firing / "Firing salvo… 30%" waiting state |
| `04-reveal-desktop.png` | Win (7–2) + both boards revealed, sunk ships |

## Status / honest limits

- Production build passes (`tsc + vite build`); demo mode was played
  end-to-end in a real browser (Firefox/Playwright) to a win + reveal.
- Live wallet play in the browser was **not** tested end-to-end here
  (no wallet in this environment) — the live `useGame` flow is a direct
  port of the smoke script that did play a full live game on Sepolia
  (player won 7–5, reveal verified), and the contract calls are the same.
  Test it with a Sepolia wallet before submitting.
- A live Sepolia game takes ~12–18 min (tx inclusion + decrypts); the
  UI shows progress for every wait, and the demo video should time-lapse
  the middle rounds.
