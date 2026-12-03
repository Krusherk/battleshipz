# Confidential Battleship — Frontend

"Battle At Sea" pirate UI for the Zama Season 5 Confidential Battleship
(v4, 6×6, salvo vs Bot, 0.001 ETH stake), wired to the live Sepolia contract.

- **Contract (Sepolia, v4):** [`0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`](https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840) — deployed 3 Dec 2026, verified on Etherscan
- **Contract docs:** `../docs/README.md`, `../docs/BUILD_REPORT.md`, `../docs/GAS.md`
- **Reference art:** `~/workspace/user/media_library/image/IMG_2248.jpeg`
  (recreated with original SVG/CSS assets — the reference image itself is
  not embedded in the UI)

## How to play

1. Connect a wallet (MetaMask) — the app switches you to Sepolia.
2. **Auto Deploy** — the contract places both fleets at random, in secret,
   in a single transaction, and stakes 0.001 ETH. Win and you get 0.002
   back; lose and the stake goes to the house pool. No decrypt wait. Your
   own ships stay hidden until you tap **Show my ships** (one signature,
   only when you ask).
3. **Start**, then tap 3 squares on the Enemy Sea and press **Fire Salvo!**
   The contract checks the shots against the encrypted board and returns
   only 3 hit/miss bits. The bot fires back automatically.
4. First to 7 hits wins. **Reveal Boards** then shows both fleets.
5. No wallet? **Play Demo (no wallet)** on the start screen plays a full
   local game with the same UI and rules, no chain — with 100 virtual
   ZAMA, 10 staked per battle, win pays 20 back. The stake is the point:
   with money on the line, public fleets would let either side snipe
   every ship and always win, so the game only works because the fleets
   are encrypted.

## Run locally

```bash
cd frontend
npm install
npm run dev      # http://localhost:5173
npm run build    # production build -> dist/
npm run preview  # serve the production build locally
```

## Deploy to Vercel

```bash
cd frontend
vercel          # or import the repo in the Vercel dashboard, root: frontend/
```

No environment variables are needed: the contract address and the public
Sepolia RPC are in `src/lib/abi.ts`. No secrets live in this folder.

**Status 30 Nov 2026:** Jake approved the deploy. Code is on GitHub
(`Krusherk/battleshipz`, commit `8d29827`, see below) but the PNG assets
could NOT be pushed through the GitHub connector — its snapshot push
rejects binary files ("not UTF-8"), so `public/assets/ships/*.png` and
`public/assets/background/*.png` are not in the repo yet and a Vercel
build from Git would ship with broken ship images. They need a real
`git push` (binary-capable) from a machine with repo access.
The Vercel connector is also blocked: every call fails 403 on team
scope `krusherks-projects` (`team_CGQh3oFhiySvAG4vFpy7ZDuB`) and the
suggested `authorize_team_access` tool does not exist in the connector
(same blocker as the Adunni deploy on 30 Nov 2026, which went through
the Vercel dashboard browser instead). Fastest path: push the PNGs
with real git, then import the repo in the Vercel dashboard with
root directory `frontend/`.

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
full live game on this contract): connect → `createGameAndDeploy` (one tx:
create + both fleets, 0.001 ETH stake escrowed) → salvos (`fireSalvo` →
public-decrypt 3 hit bits → `resolveSalvo`, sunk derived locally from the
public hit history — no onchain sunk check during rounds) → bot move
(targeted plaintext targets need no proof; hunt draws are decrypted,
3 distinct unfired cells picked, `botPickTargets` redraws on duplicates)
→ win at 7 hits → stake settles (player win: 0.002 ETH payout from the
house pool; bot win: stake to the pool) → `revealBoards` + `confirmReveal`.
Fire Salvo and cell selection are disabled whenever the onchain phase is
not the player's turn, so a tap during the bot's move can never reach the
contract. Hits paint on the board optimistically the moment the hit bits
are decrypted, before the resolve tx confirms; the next chain read
overwrites with the truth, so a failed tx can never leave a wrong board.
Every slow step shows a status banner with progress ("Deploying fleet…",
"Decrypting hit/miss…", "Bot is firing…") — never a dead screen.
Stale-RPC reads are handled by polling state until it reflects the last
transaction, and public-decrypt retries with a tight backoff (3s/6s/9s,
12s cap; relayer lag).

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
