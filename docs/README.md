# Confidential Battleship — Zama Season 5

> **One sharp design decision: only three bits ever leave the board per turn — hit or miss, three shots at a time. Ship positions are never decrypted while the game is live. After the game is over, both boards are revealed for demo replay.**

A 6×6 Battleship game on the Zama Protocol / FHEVM, Sepolia testnet. The contract places both fleets at random in a single transaction each, you shoot three squares per turn, the chain judges every shot — without ever seeing where any ship is while you play.

Built for the **Zama Developer Program Mainnet Season 5 — Special Bounty: Confidential Gaming**.

- **Deadline:** December 14, 2026, 23:59 AOE
- **Prize pool:** 5,000 cUSDT (1st: 2,500 / 2nd: 1,500 / 3rd: 1,000)
- **Bounty page:** https://www.zama.org/post/zama-developer-program-mainnet-season-5-confidential-gaming
- **Submission form:** https://forms.zama.org/zama-developer-program-mainnet-season-5-confidential-gaming
- **Demo:** not deployed yet — contract is live on Sepolia (below), frontend not built yet
- **Contract (Sepolia, v4):** [`0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`](https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840) — deployed 3 Dec 2026, block 12263009, deploy tx [`0x83343f81d3809da446335c3ed868a959ce0dfb1f12e9ee99e01b8666c89da066`](https://sepolia.etherscan.io/tx/0x83343f81d3809da446335c3ed868a959ce0dfb1f12e9ee99e01b8666c89da066). Verified on Etherscan 3 Dec 2026 ([source code](https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840#code)). House pool seeded with 0.02 ETH. The superseded v3 deployment was [`0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`](https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4) (2 Dec 2026, verified). Do NOT use the superseded v2 deployment (`0x1353584242De026069643e510C577C3f88A31BfC`, 30 Nov 2026, verified) or v1 (`0x18F13AEa969c0692d2200B12326a0dB40Af888e7`, 10×10, archived in `archive/v1/`)
- **Video:** Jake to record (3-minute real-person pitch; AI video/voice will not be considered)

## How to play

1. Open the demo, connect a Sepolia wallet.
2. **Auto Deploy** — the contract places both fleets at random (see Fairness below). There is no hand placement in this version. Setup is a single transaction (`createGameAndDeploy`: create + both fleets), no waiting on decryptions, and it stakes 0.001 ETH: win and you get 0.002 back, lose and the stake goes to the house pool. Your own ships stay hidden until you tap **Show my ships** — one signature, only when you ask for it.
3. **Start** — the game begins. You shoot first.
4. Tap three squares on the enemy sea (A–F, 1–6) per turn — a **salvo**. The contract checks the shots against the encrypted board and returns three bits: **hit** or **miss** for each. Nothing else.
5. The bot shoots back (three squares). First to 7 hits wins — that's the whole enemy fleet.
6. When the game ends, **Reveal** shows both boards so you can see where the ships were.

Fleet: 3 ships, 7 occupied cells — one of length 3, two of length 2.

**Vs Bot mode is the only mode.** A judge can play a full game solo, no second wallet, no waiting on another player. Two-player mode is out of scope for Season 5.

## How confidentiality works

The board is the secret. Everything else is just enough public information to play.

| State | Onchain form | Who can see it |
|---|---|---|
| Your ship positions | Encrypted (`euint8` cell indices) | Only you, via user decryption. Never publicly decrypted during play. |
| Bot ship positions | Encrypted | Nobody — not you, not the bot operator, not a spectator — during play. |
| Each salvo | 3 public coordinates (e.g. B3, D1, F6) | Everyone. Coordinates are not secrets. |
| Salvo result | **3 publicly decrypted bits: hit (1) or miss (0) each** | Everyone. This is the *only* thing that ever leaves the board during a turn. |
| Sunk ships | Derivable by anyone from the public hit history (zones are public row bands, so hits-in-a-zone == that ship's length means sunk) — or encrypted until someone asks (`checkSunk`/`resolveSunk`) | Everyone. Sunk is cosmetic — the win is by hit count. |
| Hit counts, turn, sunk ship type | Public | Everyone. Needed to play and to show progress. |
| Ship zones | Public by design | Everyone. Ship0 lives in rows 0–1, ship1 in rows 2–3, ship2 in rows 4–5 — exact cells stay encrypted (see Fairness). |
| Final boards | Publicly decrypted **only after the game is finished** | Everyone, for demo replay. `revealBoards()` reverts mid-game. |

What this means in practice:

- **No commit-reveal.** Classic onchain Battleship leaks at reveal time, or lets the loser walk away instead of revealing. Here there is nothing to reveal during play — the contract computes hit/miss *on the ciphertext* and only those three bits come out per turn.
- **No peeking.** There is no server, admin key, or mid-game reveal function that can show a fleet. The only reveal path is `revealBoards()` + `confirmReveal()`, both gated on the game being finished.
- **Sunk ship type is public, position is not.** When a ship sinks, the game says *what* sank (e.g. "ship 1 sunk"), never *where* it was. The sunk squares you already hit are the only positions you ever learn, and you learned them by shooting, not by decrypting the board.
- **Your own board is yours only.** You can view your own fleet (user-decrypt under your wallet key). Your opponent cannot.

### Why FHE is the right tool here

A ZK / commit-reveal Battleship has to open the board at the end to prove the result was honest. An FHE Battleship does not need to open anything to play: the contract adds, compares, and counts on encrypted cells and decrypts three booleans per turn. The game *only works* because the state can stay encrypted — that is the Season 5 brief, word for word. (The post-game reveal is a demo feature Jake chose; it happens after the result is already decided.)

## How fairness works

- **Random fleet placement via onchain encrypted randomness.** Auto Deploy uses `FHE.rand` (`randEuint16` + `rem`) to pick ship positions onchain. No wallet, server, or player supplies the randomness, so nobody can rig or predict a placement. Setup is one transaction for the whole game — `createGameAndDeploy` (create + both fleets at once, by zone construction, see below). The old `createGame` + `deployFleet` per side still exist as wrappers.
- **Zone placement, honestly disclosed.** Each ship is confined to a 2-row zone (ship0 rows 0–1, ship1 rows 2–3, ship2 rows 4–5) so that ships cannot overlap or leave the board *by construction* — no overlap check, no validity decryption. The tradeoff is that zone membership is public: everyone knows ship0 is horizontal somewhere in rows 0–1 (a length-3 ship cannot fit vertically in a 2-row zone) and the length-2 ships are horizontal or vertical inside their zones. The exact cells are still encrypted, and both fleets use the same zones, so neither side has an advantage. This is what makes placement instant: v1 hid the zone but paid ~10–20 placement transactions + decryptions per game (~2 min on Sepolia).
- **Placement draws are unbiased.** Each ship's draw is `rem(randEuint16, total)` with total 8 (len 3) or 16 (len 2) — powers of two that divide 65536 exactly, so every placement is exactly equally likely. (v1's rem mapping had bias ≤0.25%.) The bot's hunt draw (`rem 36`) has a tiny documented bias of +0.055% on the first 16 cells.
- **Bot shots use the same onchain randomness.** The bot does not run on a server picking squares in secret. In targeted mode it shoots plaintext neighbours of its unresolved hits (no secret involved, no decryption needed); in hunt mode its targets come from onchain `FHE.rand` draws. Its moves are verifiable on Sepolia like any other transaction.
- **No player-supplied randomness.** Neither player submits a seed, salt, or "random" number the other has to trust.
- **No hidden advantage for either side.** Both fleets use the same placement code, the same fleet, the same board, the same shot rules. Turn order is fixed and public (player first).
- **Verifiable.** Every salvo, hit/miss bit, and hit count is a Sepolia transaction anyone can read. A sunk-ship announcement follows from the public hit history (zones are public row bands), and `checkSunk`/`resolveSunk` still emits a `ShipSunk` event for anyone who wants it onchain. A judge can replay a full game from the chain without trusting the frontend.

## Architecture

```
┌─────────────────────────────┐
│  Frontend (web app)         │  not built yet
│  "Battle At Sea" pirate UI  │
│  dark wood + rope frame,    │
│  parchment/map background,  │
│  turquoise sea tiles,       │
│  wooden galleons            │
│                             │
│  Auto Deploy / Start        │
│  wooden buttons             │
└──────────────┬──────────────┘
               │  ethers + @zama-fhe/relayer-sdk
               │  (public decrypt, user-decrypt own board)
               ▼
┌─────────────────────────────┐
│  ConfidentialBattleship.sol │  Sepolia testnet (not deployed yet)
│  (FHEVM) v2                 │
│                             │
│  encrypted fleets (euint8)  │
│  FHE.rand zone placement    │
│  fireSalvo(3 cells)         │
│    -> 3 ebool hit bits      │
│  public decrypt: 3 bits only│
│  public: hit counts, turn,  │
│  sunk ship type, winner     │
└──────────────┬──────────────┘
               │  public decrypt via relayer/KMS
               ▼
┌─────────────────────────────┐
│  Zama relayer / KMS         │
│  decrypts ONLY the hit/     │
│  miss bits — never          │
│  the board (until reveal)   │
└─────────────────────────────┘
```

Contract: `contracts/ConfidentialBattleship.sol`. Key functions: `createGameAndDeploy`, `createGame`, `deployFleet`, `fireSalvo`, `resolveSalvo`, `botFireSalvo`, `resolveBotSalvo`, `botPickTargets`, `checkSunk`, `resolveSunk`, `revealBoards`, `confirmReveal`, `abandonGame`, `getOwnCells`, `getPublicState`.

### The look

Styled on the "Battle At Sea" reference Jake picked (dark wood frame, rope trim, parchment/map background, turquoise sea tiles, detailed wooden galleons, rope-trimmed **Auto Deploy** / **Start** buttons). Reference image: `~/workspace/user/media_library/image/IMG_2248.jpeg`. The point is a game that looks like a game — not a dev-tool demo with a grid.

## Run locally

Prerequisites: Node.js 20+, npm. No wallet or test ETH needed for the local (mock) path.

```bash
# No public repo yet — create one before submission, then clone it.
cd zama-battleship
npm install

# Contracts (compile + tests, mock FHEVM)
npx hardhat compile
npx hardhat test
```

Environment variables for Sepolia (do not commit them; use `npx hardhat vars set`):

```bash
npx hardhat vars set MNEMONIC        # deployer wallet mnemonic
npx hardhat vars set INFURA_API_KEY  # Sepolia JSON-RPC provider key
npx hardhat vars set ETHERSCAN_API_KEY  # optional, for verification
```

Never commit a private key or seed phrase.

## Test

```bash
npx hardhat test
```

13 tests, all passing locally (30 Nov 2026, mock mode, ~13s). Coverage:

- Game creation in PLACING status.
- Fleet deployment: both fleets in 1 tx each with zero decrypts → ACTIVE.
- Fleet validity by construction over 5 random fleets (straight, contiguous, in-bounds, correct zones, no overlaps) — verified by user-decrypting the player's own board.
- A stranger cannot read the player's board handles (`NotPlayer`).
- Salvo: fire 3 distinct cells, resolve 3 hit bits, masks/hit counts update correctly.
- Duplicate / out-of-bounds / out-of-turn salvos revert; `checkSunk` blocked while a salvo is resolving.
- Bot salvo end-to-end over 5 rounds (bot targets unfired, bot hits update).
- Bot targeted mode: after a bot hit, the next targets are the plaintext neighbours of the hit cells.
- Lazy sunk: the sunk mask stays 0 until `checkSunk`+`resolveSunk`, then sets and emits `ShipSunk` once per ship; a second check emits nothing new.
- A full game plays to a win at 7 hits and both boards reveal afterwards — revealed player cells match the user-decrypted board, every player hit cell is in the revealed bot fleet, the loser's fleet is fully sunk (mask 7) after a final sunk check.
- `revealBoards` reverts mid-game (`GameNotFinished`).
- `abandonGame`: player any time, stranger only after 24h.
- Gas + HCU measurement per function (see `docs/GAS.md`).
- Full-game timing test with smart targeting (parity scan + neighbour follow-up), wall-clock per phase (see `docs/GAS.md`).

## Speed (mock + LIVE Sepolia, 30 Nov 2026)

Mock full game with smart targeting: **1.3–2.5s wall-clock** (6–10 rounds; ~100ms per player salvo incl. decrypt, ~100–170ms per bot move). Placement: 2 transactions, 0 decryptions.

**Live on Sepolia (game 1, 9 rounds, player won 7–5):** placement ~24s
(0 decrypts); player salvo ~28s avg, bot move ~31s avg; public decrypts avg
5.1s (max 19.5s, relayer lag on the first call). **Full game ~18 min
wall-clock as played** (~12–13 min lean — rounds no longer run the sunk checks) —
Sepolia tx inclusion (6–45s per tx) dominates, so the ~2–3 min target was
not met live. Live HCU matches mock exactly (`deployFleet` 5,979,928,
`fireSalvo`/`botFireSalvo` 3,579,480). Whole game cost 0.00040273 ETH. Full
numbers, including the two public-RPC crashes the game survived via resume,
in `docs/GAS.md` and `docs/BUILD_REPORT.md`.

## Deploy to Sepolia

**Done for v4 (3 Dec 2026):** deployed at
[`0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`](https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840)
(block 12263009, deploy tx `0x83343f81d3809da446335c3ed868a959ce0dfb1f12e9ee99e01b8666c89da066`).
Record: `deployments/sepolia-v4.json`. House pool seeded with 0.02 ETH
(`fundPool`, tx `0x25ab2012e0ff0fd132243f0b1690114e600cb297d0ac593d5fa00a11f030b62b`).
Full vs-Bot game smoke test live: see `docs/BUILD_REPORT.md`. **Verified
on Etherscan 3 Dec 2026** — source code at
https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840#code
(`npx hardhat verify --network sepolia 0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`;
first attempts failed because Etherscan had not indexed the deployment yet).

**Done for v3 (2 Dec 2026):** deployed at
[`0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`](https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4)
(block 12256281, deploy tx `0x0c9fbcb9039a490d495868fac76bb82c99cc63618bdac097219b15a178b63308`).
Record: `deployments/sepolia-v3.json`. Full vs-Bot game smoke test live:
see `docs/BUILD_REPORT.md`. **Verified on Etherscan 2 Dec 2026** — source
code at https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4#code
(`npx hardhat verify --network sepolia 0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`).

**Done for v2 (30 Nov 2026):** deployed at
[`0x1353584242De026069643e510C577C3f88A31BfC`](https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC)
(block 12243283), full vs-Bot game smoke-tested live (player won 7–5,
reveal verified — see `docs/BUILD_REPORT.md`, log
`deployments/smoke-v2.log.jsonl`). Record: `deployments/sepolia-v2.json`.
**Verified on Etherscan 30 Nov 2026** — source code at
https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC#code
(`npx hardhat verify --network sepolia 0x1353584242De026069643e510C577C3f88A31BfC`;
note: `hardhat.config.ts` now uses a single Etherscan API V2 key — the old
per-network key config hit Etherscan's deprecated V1 endpoint).

To redeploy (only if the contract changes):

1. Fund the deployer wallet with Sepolia ETH.
2. Set vars (`MNEMONIC`, `INFURA_API_KEY`, `ETHERSCAN_API_KEY` via `npx hardhat vars set`).
3. Deploy: `npm run deploy:sepolia` (uses `hre.ethers.deployContract` in `scripts/deploy.ts`, not hardhat-deploy). Save the address, verify on Etherscan.
4. Set the frontend env to the deployed address, deploy to Vercel (Jake's approval needed).
5. Smoke-test a full vs-Bot game on the live Sepolia demo before submitting (`npx hardhat run scripts/smoke-sepolia-v2.ts --network sepolia`; resume an interrupted game with `RESUME_GAME_ID=<id>`).

## Judging-criteria mapping

Season 5 criteria (from the official bounty page): gameplay/UX, confidentiality design, fairness, functionality, demo quality, code quality.

| Criterion | How this entry answers it |
|---|---|
| **Gameplay / UX** | A real game people know — Battleship, now fast: 6×6, three ships, three shots per turn, a full game in 6–10 rounds. Vs Bot mode so a judge plays a full game solo in minutes. One-tap Auto Deploy (1 tx, no decrypt wait), one-tap salvos. Pirate "Battle At Sea" art direction, not a grey grid. |
| **Confidentiality design** | The three-bit rule per turn: only hit/miss bits ever leave the board during play; positions are never decrypted while the game is live. Sunk-ship *type* is public (derivable from the public hit history; the onchain check is only a manual re-check), sunk-ship *position* is not. No commit-reveal, no mid-game reveal, no admin peek. Zone membership is public by design and disclosed, exact cells are not. **The stake is what makes this load-bearing: with 0.001 ETH on the line, public fleets would let either side snipe every ship and always win — the game breaks if the state were public.** |
| **Fairness** | Fleet placement and bot shots both use onchain `FHE.rand` — no player or server supplies randomness. Same fleet, same rules, both sides. Placement draws are unbiased (power-of-two totals); the only bias anywhere is the bot hunt draw (+0.055%), documented. Every salvo and result is a verifiable Sepolia transaction. |
| **Functionality** | Full game loop tested end-to-end locally: create → deploy fleets (1 tx each, 0 decrypts) → salvos → hit/miss → sunk derived locally from hits → win at 7 hits → reveal. **And live on Sepolia 30 Nov 2026: full 9-round game, player won 7–5, reveal verified against the user-decrypted board.** |
| **Demo quality** | Live Sepolia contract + a sub-3-minute real-person video showing a full demo flow: Auto Deploy → Start → salvos → sunk ship → win → reveal. Frontend not built yet; video not recorded yet (Jake). Note for the video: a full live game takes ~12–18 min on Sepolia, so time-lapse the middle rounds. |
| **Code quality** | Clean, commented contract; 13 passing tests; measured gas/HCU in `docs/GAS.md`; versions pinned to the official template; no hardcoded secrets. |

## Why Battleship, why now

Research first: `~/workspace/research_notes/zama-confidential-games-past-20261130-1008/report.md`.

- No good, playable Zama/FHEVM Battleship on Sepolia was found. The only Zama Battleship in the old fhEVM README was explicitly *transparent* — nothing encrypted. The real Battleship precedents are on Fhenix (battleFHEps) and Nillion (BattleshipX), not Zama.
- The Season 5 field is already crowded in the obvious genres: liar's dice (Blind Cup), card games (Kryphochroma), hidden-number guessing (Sealed Fortune), blackjack (Cipher21 won Season 2 with it). Battleship is a genuine gap.
- The strongest entrants all share one pattern — reveal as little as possible (Blind Cup: one HELD/LIAR bit, cups never opened; the smuggling game: score never decrypted). This entry follows that pattern in a new genre during play: three hit/miss bits per turn, boards sealed until the game is over.
- Known pitfalls from past games, designed around here: decryption latency dominates UX (so one decrypt per salvo — three bits at once — with a clear waiting state, never real-time twitch play); relayer lag right after a transaction (retry, don't fail); a full encrypted-board shuffle is gas-heavy (so sparse ship cells + `FHE.rand` zone placement, not a shuffled grid); two-player liveness kills demos (so Vs Bot first).

## Repo layout

```
zama-battleship/
├── contracts/
│   └── ConfidentialBattleship.sol  # v2 FAST (6x6, salvo, zone placement)
├── archive/
│   └── v1/                         # v1 contract + tests + README (superseded, do not deploy)
├── test/
│   └── ConfidentialBattleship.ts   # v2 tests (13)
├── scripts/
│   ├── deploy.ts                   # Sepolia deploy (writes deployments/sepolia-v2.json)
│   └── smoke-sepolia-v2.ts         # live full-game smoke test (new game or RESUME_GAME_ID=<id>)
├── deployments/
│   ├── sepolia.json                # v1 deployment (superseded, do not reuse)
│   ├── sepolia-v2.json             # v2 deployment record (address, tx, block, gas)
│   └── smoke-v2.log.jsonl          # live game-1 log (124 lines)
├── docs/
│   ├── README.md                   # this file
│   ├── DESIGN_PLAN.md              # v2 locked design at top, v1 sections marked superseded
│   ├── BUILD_REPORT.md             # what was built, versions, results, next steps
│   └── GAS.md                      # measured gas/HCU + timings (v2 + v1)
├── hardhat.config.ts
└── package.json
```

Frontend, video script, X post draft, submission checklist: not started yet (frontend phase, after Sepolia deploy).

## Status

- Contract: v2 built, 13/13 tests passing locally (mock mode), 30 Nov 2026.
- v1: superseded, archived in `archive/v1/`; its Sepolia deployment (`0x18F13AEa969c0692d2200B12326a0dB40Af888e7`) must NOT be reused.
- Sepolia deploy (v2): **DONE 30 Nov 2026** — `0x1353584242De026069643e510C577C3f88A31BfC`, block 12243283. Full game played live (player won 7–5, reveal verified). Etherscan verification **DONE 30 Nov 2026** (source verified).
- Frontend: NOT STARTED.
- Video (Jake records): NOT DONE.
- X post: NOT DONE.
- Zama submission: NOT DONE.
