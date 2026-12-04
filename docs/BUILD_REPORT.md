# Build report — Confidential Battleship contract

**Date:** 3 Dec 2026 (v4)
**Scope:** contract + frontend + Sepolia deploy. No submission, no video/voice, no X post.

## v4 STAKE (CURRENT — built + deployed 3 Dec 2026, supersedes v3)

### Locked decisions (Jake, 3 Dec 2026)

The stake is the point of the game: with a stake on the line, public fleets
would let you snipe every ship and always win, so the confidentiality is
load-bearing. Live stake is a fixed 0.001 ETH per game; demo stakes virtual
ZAMA (100 to start, 10 per battle, win pays 20 back).

### v4 Sepolia deploy + live smoke test (3 Dec 2026)

**Deployment** (`deployments/sepolia-v4.json`, `scripts/deploy-v4.ts`):

| Field | Value |
|---|---|
| Contract | `0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840` |
| Etherscan | https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840 |
| Deploy tx | `0x83343f81d3809da446335c3ed868a959ce0dfb1f12e9ee99e01b8666c89da066` |
| Block | 12263009 |
| Deploy gas | 28,359,810 |
| Deployer | `0x133aa08b90246344227cF0ba546beb471A406A8e` (balance 0.045497836 ETH before) |
| Pool seed | 0.02 ETH (`fundPool`, tx `0x25ab2012e0ff0fd132243f0b1690114e600cb297d0ac593d5fa00a11f030b62b`) |
| Verification | **VERIFIED 3 Dec 2026** — `npx hardhat verify --network sepolia` succeeded (first attempts failed: Etherscan had not indexed the deployment yet). Source: https://sepolia.etherscan.io/address/0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840#code |

**What changed in v4 (contract):** `createGameAndDeploy` is payable with the
fixed 0.001 ETH stake (`STAKE_AMOUNT`, `IncorrectStake` unless exact);
the stake is escrowed and `stakePlaced` is set. On finish, `_settleStake`
runs: player win pays 0.002 ETH (stake + 0.001 reward from the house pool),
bot win forfeits the 0.001 to the pool, and the reward is capped at the pool
balance so an empty pool still pays the stake back. `fundPool()` is
deployer-only. `abandonGame` forfeits the stake to the pool. The game is
marked FINISHED and `stakeSettled` is set before any payout
(checks-effects-interactions), so a stake pays out at most once; there is
no withdraw function and no drain path. Events: `StakePlaced`, `Payout`,
`StakeForfeited`, `PoolFunded`. New views: `housePool()`, `getStakeState()`,
`STAKE_AMOUNT` / `REWARD_AMOUNT` / `WIN_PAYOUT`. Legacy `createGame()` games
carry no stake. Mock `createGameAndDeploy` gas: 3,014,313 (HCU 11,959,856 —
same as v3).

**What changed in v4 (frontend):** setup sends 0.001 ETH value in the one
setup tx; the HUD shows the stake and the house pool; the win/lose screen
shows the payout (read from the `Payout` event). Demo mode stakes virtual
ZAMA (100 start, 10 per battle, win 20 back, `localStorage`, top-up to 100
at 0). Optimistic UI: hits paint when the hit bits decrypt, before the
resolve tx confirms; a failed salvo re-reads chain state so a wrong board
cannot stick. Decrypt backoff tightened (3s/6s/9s, 12s cap); polling 750ms;
bot replay 200ms/shot + 400ms hold; demo pacing sleeps cut to 100–200ms.

**Tests: 24 passing, 0 failing** (mock mode, 3 Dec 2026, ~26s): the 18 v3
tests plus 6 stake tests — setup escrows 0.001 / wrong value reverts;
`fundPool` deployer-only + pool tracking; player win pays 0.002;
bot win forfeits to the pool; abandon forfeits; empty pool pays the stake
back only.

**Live full game** (`scripts/smoke-sepolia-v4.ts`, log
`deployments/smoke-v4.log.jsonl`) — game 1 on the v4 contract, deployer as
player, smart targeting. **PASSED 3 Dec 2026: bot won 7–5 in 6 rounds.**
Setup → finish **~7m05s** wall clock; setup → reveal verified **~8m11s**
of active game time (v3: 11m17s over 9 rounds). Per-round ~71s (v3: ~75s)
— the live floor is Sepolia block time + decrypt latency, which did not
change; v4's wins are responsiveness (optimistic paint, tighter backoff,
750ms polling, snappier replay), not total time. 23 txs total incl.
retries after 2 transient failures (a reverted `resolveSalvo` and a
bot-hunt redraw miss — both recovered by the script's retry paths).
Game cost: 63,336,378 gas, ~0.0095 ETH gas + the 0.001 stake forfeited
(bot won). Stake settlement: exactly one `StakeForfeited` event, 0.001 ETH;
`stakeSettled=true`; pool now **0.021 ETH** onchain. (The player-win path
— exactly one `Payout` of 0.002 ETH — is covered by the 24 unit tests; it
did not trigger live because the bot won.) Reveal: player cells
[1,2,3,20,21,27,33], bot cells [3,4,5,14,15,32,33]; own-board decrypt
matched; sunk counts matched (bot 3, player 7); all 7 hits verified.
Public decrypts: 19 calls, avg 4.9s, max 9.5s. Balances after: deployer
**0.014723895862666172 ETH** (down from 0.0252); contract/pool **0.021 ETH**;
Jake's wallet untouched at ~0.0377 ETH. Note: the deployer can no longer
afford another 0.02 ETH pool seed — a future redeploy would need Jake to
top it up, or a smaller seed.

## v2 FAST (built 30 Nov 2026, supersedes v1)

### Locked decisions (Jake, 30 Nov 2026)

1. 6×6 board, 3-ship fleet (3,2,2 = 7 cells to win).
2. Placement: contract-random only (Auto Deploy), by zone construction — whole fleet in one tx, zero decrypts.
3. Mode: vs Bot only.
4. Stakes: free play.
5. Endgame: reveal both boards after the game is over (for demo). `revealBoards()` reverts mid-game.
6. Shots: salvo, 3 per turn in one tx; only the 3 hit bits are publicly decrypted.
7. Sunk is lazy and cosmetic (win is by hit count 7). The contract keeps
   sunk ebools encrypted until someone asks (`checkSunk`/`resolveSunk`);
   the frontend derives sunk locally from the public hit history instead
   (2 Dec 2026) and never runs the onchain check during rounds.

### Versions verified (30 Nov 2026)

Same pinned stack as v1 — checked in `package.json`, NOT upgraded:

| Package | Version used | Source |
|---|---|---|
| `@fhevm/solidity` | 0.11.1 | template pin `^0.11.1` |
| `@fhevm/hardhat-plugin` | 0.4.2 | template pin `^0.4.2` |
| `@fhevm/mock-utils` | 0.4.2 | template pin `^0.4.2` |
| `@zama-fhe/relayer-sdk` | 0.4.1 | template pin `^0.4.1` (installed; frontend use) |
| `hardhat` | 2.28.6 | template pin `^2.28.6` |
| Solidity | 0.8.27 | template config |
| Node | 24.22.1 (local) | requires ≥20 |

**Deliberately not used:** `@fhevm/solidity` 0.13.4, the newest on npm (7 Oct 2026).
The FHEVM stack only works together at specific pins; the template/plugin pin
0.11.1. Re-check before Sepolia deploy in case the template moves.

### What was built (v2)

- `contracts/ConfidentialBattleship.sol` — REWRITTEN as v2 (same filename, so
  deploy script/tests/frontend keep working). v1 archived verbatim in
  `archive/v1/` with a README noting the v1 Sepolia deployment. Compiles with
  Hardhat 2 + `viaIR: true`.
- `test/ConfidentialBattleship.ts` — REWRITTEN, 15 tests (v1 suite archived; 13 v2 tests + 2 for `createGameAndDeploy`, added 2 Dec 2026).
- `scripts/deploy.ts` — unchanged (same contract name); NOT run for v2.
- `docs/DESIGN_PLAN.md` — v2 section at top (locked design, zone layout,
  salvo, lazy sunk, why faster, mock timings); v1 sections marked superseded.
- `docs/README.md` — rewritten for v2, no placeholders.
- `docs/GAS.md` — v2 section at top; v1 table kept below, marked superseded.
- `archive/v1/README.md` — v1 archive note (10×10/17 cells, Sepolia
  `0x18F13AEa969c0692d2200B12326a0dB40Af888e7`, superseded by v2 for speed).

### Contract design (v2, one paragraph)

Sparse encrypted ship cells (7 per fleet, `euint8` 0–35), never a 36-cell
grid. Placement is zone construction: each ship is confined to a 2-row band
(ship0 rows 0–1, ship1 rows 2–3, ship2 rows 4–5), so a whole fleet is valid by
construction — no overlap check, no validity decrypt, one `deployFleet` tx
per side, or a single `createGameAndDeploy` tx (2 Dec 2026) that does create
+ both fleets at once. Each ship is drawn as an unbiased index into its valid placements
(`rem(randEuint16, total)`, totals 8/16 are powers of two, so unbiased),
split with comparisons + `FHE.select` (NOT div/rem — measured 35% cheaper,
same mapping). A salvo computes 3 hit bits + per-ship hit-count updates +
3 sunk ebools on ciphertext and decrypts ONLY the 3 hit bits (two-step
`fireSalvo` → `resolveSalvo`); sunk ebools stay encrypted until someone asks
(`checkSunk`/`resolveSunk`) — the contract's manual re-check; the frontend
derives sunk locally from the public hit history during rounds (2 Dec 2026).
Win is by hit count 7. The bot's targets come
from public state only: plaintext neighbours of unresolved hits (targeted
mode, no decrypt) or 3 uniform hunt draws (hunt mode). Public shot history
is 36-bit masks (`uint64`). Endgame reveal is gated on `STATUS_FINISHED` and
is the only path that ever decrypts ship cells.

### Test results (v2)

`npx hardhat test` — **15 passing, 0 failing, ~14s** (mock mode, 2 Dec 2026,
re-run with the same result):

1. Creates a game in PLACING status.
2. Deploys both fleets in 1 tx each with zero decrypts → ACTIVE.
3. Fleet validity by construction over 5 random fleets (straight, contiguous, in-bounds, correct zones, no overlaps).
4. A stranger cannot read the player's board handles.
5. Salvo: fire 3 cells, resolve 3 hit bits, masks/hits update correctly.
6. Duplicate / out-of-bounds / out-of-turn salvos revert; `checkSunk` blocked while resolving.
7. Bot salvo end-to-end over 5 rounds (targets unfired, hits update).
8. Bot targeted mode: after a bot hit, next targets are the plaintext neighbours.
9. Lazy sunk: mask stays 0 until checkSunk+resolveSunk, then sets + emits ShipSunk once per ship; second check emits nothing new.
10. Win at 7 hits + reveal afterwards (revealed player cells match the user-decrypted board; every player hit is in the revealed bot fleet; loser's fleet fully sunk after final check).
11. `revealBoards` reverts mid-game.
12. `abandonGame`: player any time, stranger only after 24h.
13. Gas + HCU measurement per function + full-game timing test with smart targeting (now also measures `createGameAndDeploy`: 3,012,169 gas / 11,959,856 HCU in mock).
14. `createGameAndDeploy`: one tx creates a game with both fleets → ACTIVE (emits `GameCreated` + `FleetsDeployed`; further `deployFleet` reverts; next game still gets the next id).
15. Salvo plays from a game created via `createGameAndDeploy` (masks/hits update correctly).

### v3 single-transaction setup (2 Dec 2026 — built, NOT yet deployed)

Jake wanted setup in one wallet popup instead of three (`createGame` +
`deployFleet` ×2, plus the auto own-fleet decrypt signature). Changes:

- Contract: `createGame()` / `deployFleet()` bodies moved to internal
  `_createGame()` / `_deployFleet()` (internal calls preserve `msg.sender`,
  so the `NotPlayer` check still works); the externals are thin wrappers
  with identical behaviour. New `createGameAndDeploy()` composes them:
  create + both fleets in one call, same events, ends ACTIVE. No game-logic
  change. Mock gas/HCU: 3,012,169 gas / 11,959,856 HCU (~60% of the inferred
  ~20M per-tx limit).
- Frontend: `setupGame()` sends one `createGameAndDeploy` tx; the automatic
  own-fleet decrypt is gone from setup — "Show my ships" is a manual button
  on the Your Fleet tab (one signature, only when tapped). `newGame()` /
  `autoDeploy()` remain for resuming a PLACING game.
- Tests: 15 passing (see list above).

**DEPLOYED 2 Dec 2026.** v3 is live at
[`0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`](https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4)
(deploy tx `0x0c9fbcb9039a490d495868fac76bb82c99cc63618bdac097219b15a178b63308`,
block 12256281, record `deployments/sepolia-v3.json`). The address is swapped
in `frontend/src/lib/abi.ts` and the docs that quote it. The merged targeted
bot move (resolveSalvo also fires the bot's salvo in targeted mode) went in
with the same deploy — 18 tests passing, full game verified in the browser
test (targeted round 3 txs, hunt round 4 txs). Etherscan source verification DONE 2 Dec 2026 — source:
https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4#code

### v3 Sepolia deploy + live smoke test (2 Dec 2026, DONE)

**Deployment** (`deployments/sepolia-v3.json`):

| Field | Value |
|---|---|
| Contract | `0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4` |
| Etherscan | https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4 |
| Deploy tx | `0x0c9fbcb9039a490d495868fac76bb82c99cc63618bdac097219b15a178b63308` |
| Block | 12256281 |
| Deploy gas | 26,523,780 |
| Deployer | `0x133aa08b90246344227cF0ba546beb471A406A8e` (balance 0.050979540 ETH before) |
| Verification | **VERIFIED 2 Dec 2026** — `npx hardhat verify --network sepolia` succeeded. Source: https://sepolia.etherscan.io/address/0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4#code |

**Live full game** (`scripts/smoke-sepolia-v3.ts`, log
`deployments/smoke-v3.log.jsonl`, 111 lines) — game 1 on the v3 contract,
played with smart targeting. **Bot won 7–6 in 9 rounds, 11m17s wall-clock.**
Setup was 1 tx (`createGameAndDeploy`, 8,404,612 gas, HCU 11,959,856 =
mock exactly). 5 rounds merged (3 txs each), 4 rounds hunt (4 txs each);
34 txs total, **0 sunk-check txs**. Reveal verified: 7 distinct cells per
board, every hit in the revealed fleet. **User-decrypt ("Show my ships")
proven live**: the player's own board decrypted under the wallet key
matches the revealed board exactly. **Locally derived sunk proven live**:
the sunk masks computed from the public hit masks match the masks computed
from the revealed boards (bot 3, player 7). Two transient `execution
reverted` failures mid-game auto-recovered via the retry paths. Whole game
cost 0.0054817 ETH by balance delta (deployer 0.050979540 →
0.045497836 ETH). See `docs/GAS.md` for the full table.

### v2 Sepolia deploy + live smoke test (30 Nov 2026, DONE)

**Deployment** (`deployments/sepolia-v2.json`, `scripts/deploy.ts` updated to
record it; `deployments/sepolia.json` is still v1, untouched):

| Field | Value |
|---|---|
| Contract | `0x1353584242De026069643e510C577C3f88A31BfC` |
| Etherscan | https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC |
| Deploy tx | `0xc1def29c09d493c76c1d6cd18e61d18ebb8b8b0dfff3c6e31411c588b040512b` |
| Block | 12243283 |
| Deploy gas | 24,511,589 |
| Deployer | `0x133aa08b90246344227cF0ba546beb471A406A8e` (balance 0.039083665 ETH before) |
| Verification | **VERIFIED 30 Nov 2026** — `npx hardhat verify --network sepolia` succeeded (Etherscan API V2 single-key config; first attempt failed on the deprecated V1 endpoint). Source: https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC#code |

**Live full game** (`scripts/smoke-sepolia-v2.ts`, log
`deployments/smoke-v2.log.jsonl`, 124 lines) — game 1 on the v2 contract,
played with smart targeting (parity scan + neighbour follow-up, public state
only), 9 rounds, **player won 7–5**. Placement: `createGame` (12.8s) +
2× `deployFleet` (12.3s + 11.6s) = **~24s, 0 decrypts**. Reveal:
`revealBoards` + `confirmReveal`, then verified — revealed player cells
`[1,2,3,12,13,25,26]` match the player's own user-decrypted board
(`ownBoardMatch: true`), revealed bot cells `[3,4,5,14,20,27,28]`, every
public hit cell is in the revealed fleet (`hitsVerified: true`). Bot fleet
fully sunk by the end (sunk mask 7); player fleet mask 3. One bot hunt redraw
worked as designed (draws `[24,7,24]` had a duplicate → `botPickTargets` →
new draws). Live gas/HCU per function and decrypt latency are in
`docs/GAS.md` — headlines: `deployFleet` live 5,979,928 HCU (exactly the mock
number), `fireSalvo`/`botFireSalvo` 3,579,480 HCU, `resolveSalvo` 0–1,809,096
HCU, everything else 0 HCU. Public decrypts: 30 calls, **avg 5.1s, max
19.5s** (first one, relayer lag — needed 3 attempts; one other needed 2).
Full game: **17m57s wall-clock end-to-end** (first `createGame` tx to final
verify), of which ~15m50s active script time across 3 runs — the ~2–3 min
target was NOT met. Per round: player salvo ~28s avg, bot move ~31s avg
(typical; two early bot moves took 55–66s incl. sunk checks + crash
recovery). Sepolia tx inclusion (6–45s per tx) + decrypt latency dominate;
the contract itself is not the bottleneck. Total game cost: 91,162,864 gas
(all txs), **0.00040273 ETH** by balance delta (0.039083665 → 0.038680935
ETH). Balance after: **0.038680935 ETH** — well above the 0.01 ETH floor.

**What went wrong live (all transport/RPC, none contract):**

1. **2× `HeadersTimeoutError` crashes** (undici, public RPC hung) — once
   mid-round-1 after the bot salvo was mined but before its resolve was sent,
   once after round 3's player salvo. The process died outright because the
   error is thrown asynchronously and escapes try/catch. Fix applied in
   `scripts/smoke-sepolia-v2.ts`: process-level `uncaughtException` /
   `unhandledRejection` handlers that log a clean FAILED line and exit 1.
   The game was resumed twice from on-chain state
   (`RESUME_GAME_ID=1`) with zero loss — the resume path is the designed
   recovery, and it worked.
2. **2× transient `execution reverted` on the first `resolveSalvo` attempt**
   after a `fireSalvo` — the load-balanced RPC served a stale pre-tx phase,
   so the resolve's gas-estimation call reverted (WrongPhase). Auto-recovered
   by re-reading state and re-resolving via the `PHASE_*_RESOLVING` path.
3. **1× sunk check skipped (stale read)** — `getPendingSunkHandles` hit a
   lagging node before it saw the `checkSunk` tx (`NoPendingSunkCheck`).
   Cosmetic only; later sunk checks succeeded.
4. **1× `nonce too low` on a sunk check** — ethers' nonce came from a
   lagging node. Cosmetic only; skipped.
5. **First resume attempt failed instantly** — my script bug: the placement
   loop called `deployFleet` unconditionally, which reverts `NotPlacing` on
   an ACTIVE game. Fixed: placement runs only while status is PLACING, with
   per-side try/catch + state re-read.

**Honest status change:** v2 is now verified live on Sepolia (deploy +
full game + reveal), but a full game takes ~10–18 min on Sepolia, not 2–3.
The frontend must show per-move progress and tolerate slow inclusion; the
demo video should time-lapse the middle rounds.

### Measured gas/HCU + timing (v2, mock)

See `docs/GAS.md`. Headlines: `deployFleet` 1.43–1.65M gas / 5,979,928 HCU
(heaviest call, ~30% of an inferred ~20M per-tx limit; was 9,141,640 HCU
with the div/rem split — comparison split cut it 35%); `fireSalvo` /
`botFireSalvo` 1.72–1.76M gas / 3,579,480 HCU; `resolveSalvo` 1,809,096 HCU
in hunt mode (≈0 in targeted mode); `resolveBotSalvo` / `checkSunk` /
`resolveSunk` / `revealBoards` / `confirmReveal` 0 HCU. Full mock game:
**1.3–2.5s wall-clock** (6–10 rounds, smart targeting; ~100ms per player
salvo, ~100–170ms per bot move). Sepolia projection ~3.5–7 min for a typical
game (see `docs/GAS.md`) — the ~2–3 min target is best-case only and must be
re-measured live.

### Known limitations (v2, honest list)

1. **Zone membership is public by design** — ship0 is horizontal in rows
   0–1, len-2 ships are horizontal/vertical in their zones. Exact cells stay
   encrypted; both fleets share the same zones. Documented in the contract,
   README and DESIGN_PLAN.
2. **`createGameAndDeploy` is the heaviest call (11.96M HCU mock, ~60% of
   the inferred limit).** The two `deployFleet`s inside it are 5.98M HCU
   each. Mock HCU ≠ Sepolia HCU; re-measure live before submitting.
3. **Bot hunt draw bias +0.055%** (rem 36). Placement draws are unbiased.
4. **Mock wall-clock (1.3–2.5s/game) is not Sepolia time.** Sepolia
   projection ~3.5–7 min; ~2–3 min is best-case only.
5. **A stuck pending salvo** blocks the game until anyone calls the resolve
   function (permissionless, no onchain timeout). A pending sunk check whose
   handles go stale after a new salvo just needs `checkSunk` called again.
6. **Bot is one difficulty level** (uniform hunt + neighbour targeting with
   lowest-unfired padding). In mock test games the bot won 2 of the first 5
   full games against parity-scan + neighbour targeting — competitive, not a pushover.
7. **No player placement, no 2-player, no stakes** — locked out by Jake.
8. **Sepolia smoke test DONE 30 Nov 2026** — full game played live
   (player won 7–5, reveal verified). See the Sepolia section above for the
   live numbers and the transport/RPC issues found. Real relayer latency and
   HCU pricing are now measured live: decrypt avg 5.1s, HCU matches mock.

### What is next (in order)

1. **Jake:** approve Sepolia deploy of **v2** + provide a funded Sepolia wallet
   (test ETH) and confirm the deployer address. Do NOT reuse the v1 deployment.
2. ~~Deploy v2 to Sepolia (`npm run deploy:sepolia`), verify on Etherscan, record
   the address, re-measure HCU + round time on Sepolia, smoke-test a full vs-Bot game
   live (placement → salvos → sunk → win → reveal).~~ **DONE 30 Nov 2026:**
   v2 deployed at `0x1353584242De026069643e510C577C3f88A31BfC`, full game played
   live (player won 7–5, reveal verified), HCU re-measured live (matches mock).
   Etherscan verification **DONE 30 Nov 2026** — contract verified on Sepolia Etherscan
   (https://sepolia.etherscan.io/address/0x1353584242De026069643e510C577C3f88A31BfC#code).
3. Frontend in the "Battle At Sea" pirate style (dark wood + rope frame,
   parchment/map background, turquoise sea tiles, wooden galleons,
   Auto Deploy / Start buttons) — reference:
   `~/workspace/user/media_library/image/IMG_2248.jpeg`. Note the frontend must
   drive salvos (3 cells per turn), targeted bot moves (no proof needed) vs hunt
   moves (decrypt 3 draws, pick 3 distinct unfired), and lazy sunk checks after
   hitting salvos.
4. Jake records the 3-minute real-person video pitch; draft the X post.
5. Submit via the Zama form before 14 Dec 2026, 23:59 AOE.

### Files (v2)

- [contracts/ConfidentialBattleship.sol](sandbox://workspace/zama-battleship/contracts/ConfidentialBattleship.sol)
- [test/ConfidentialBattleship.ts](sandbox://workspace/zama-battleship/test/ConfidentialBattleship.ts)
- [archive/v1/ConfidentialBattleship.sol](sandbox://workspace/zama-battleship/archive/v1/ConfidentialBattleship.sol)
- [archive/v1/ConfidentialBattleship.test.ts](sandbox://workspace/zama-battleship/archive/v1/ConfidentialBattleship.test.ts)
- [archive/v1/README.md](sandbox://workspace/zama-battleship/archive/v1/README.md)
- [scripts/deploy.ts](sandbox://workspace/zama-battleship/scripts/deploy.ts)
- [scripts/smoke-sepolia-v2.ts](sandbox://workspace/zama-battleship/scripts/smoke-sepolia-v2.ts) — live Sepolia smoke test (new game or `RESUME_GAME_ID=<id>`), 30 Nov 2026
- [deployments/sepolia-v2.json](sandbox://workspace/zama-battleship/deployments/sepolia-v2.json) — v2 Sepolia deployment record (address, tx, block, gas)
- [deployments/smoke-v2.log.jsonl](sandbox://workspace/zama-battleship/deployments/smoke-v2.log.jsonl) — full live-game log, 124 lines
- [docs/DESIGN_PLAN.md](sandbox://workspace/zama-battleship/docs/DESIGN_PLAN.md)
- [docs/README.md](sandbox://workspace/zama-battleship/docs/README.md)
- [docs/GAS.md](sandbox://workspace/zama-battleship/docs/GAS.md)
- [docs/BUILD_REPORT.md](sandbox://workspace/zama-battleship/docs/BUILD_REPORT.md)

---

## v1 sections (SUPERSEDED 30 Nov 2026 — kept for history; see `archive/v1/`)

1. 10×10 board, classic 5-ship fleet, 17 cells.
2. Placement: contract-random only (Auto Deploy).
3. Mode: vs Bot only.
4. Stakes: free play.
5. Endgame: reveal both boards after the game is over (for demo). `revealBoards()` reverts mid-game.

## Versions verified [v1] (30 Nov 2026)

Checked against the npm registry and the official `fhevm-hardhat-template`
(v0.4.1, `main` branch). These are the template pins — used exactly:

| Package | Version used | Source |
|---|---|---|
| `@fhevm/solidity` | 0.11.1 | template pin `^0.11.1` |
| `@fhevm/hardhat-plugin` | 0.4.2 | template pin `^0.4.2` |
| `@fhevm/mock-utils` | 0.4.2 | template pin `^0.4.2` |
| `@zama-fhe/relayer-sdk` | 0.4.1 | template pin `^0.4.1` (installed; frontend use) |
| `hardhat` | 2.28.6 | template pin `^2.28.6` |
| Solidity | 0.8.27 | template config |
| Node | 24.22.1 (local) | requires ≥20 |

**Deliberately not used:** `@fhevm/solidity` 0.13.4, the newest on npm (7 Oct 2026).
The FHEVM stack only works together at specific pins; the template/plugin pin
0.11.1. Re-check before Sepolia deploy in case the template moves.
API confirmed in the installed 0.11.1 source: `FHE.randEuint8(upperBound)` is
`[0, upperBound)` with power-of-two bounds; `FHE.div`/`FHE.rem` take plaintext
divisors; `FHE.asEuint8(euint16)` casts; public decryption is the 3-step
`makePubliclyDecryptable → publicDecrypt → FHE.checkSignatures` flow (removed
`requestDecryption` in v0.9 is not used anywhere). `ZamaEthereumConfig` is the
config (not the removed `SepoliaConfig`).

## What was built [v1]

- `contracts/ConfidentialBattleship.sol` — the game contract. Compiles with
  Hardhat 2 + `viaIR: true` (needed: the `Game` struct is large enough to hit
  "stack too deep" without viaIR).
- `test/ConfidentialBattleship.ts` — 10 tests.
- `scripts/deploy.ts` — Sepolia deploy via `hre.ethers.deployContract`
  (NOT hardhat-deploy, which is known to break Sepolia broadcasts). Not run.
- `hardhat.config.ts` — template config minus `hardhat-deploy` and the
  `FHECounter` task; `MNEMONIC`/`INFURA_API_KEY`/`ETHERSCAN_API_KEY` via
  `npx hardhat vars set`.
- `docs/DESIGN_PLAN.md` — updated to the locked decisions (incl. the endgame
  reveal overriding the plan's original "never reveal" recommendation).
- `docs/README.md` — rewritten, no placeholders.
- `docs/GAS.md` — measured gas/HCU.

### Contract design (one paragraph)

Sparse encrypted ship cells (17 per fleet, `euint8` 0–99), never a 100-cell
grid. Placement is one ship per tx: a 16-bit `FHE.rand` draw is rem-mapped
into the set of valid placements for that ship (bias ≤0.25%, documented),
split with plaintext div/rem into orientation/row/col, and overlap with
already-placed ships is reduced to one publicly decrypted validity `ebool`
(rejection sampling). A shot computes hit + 5 sunk bits on ciphertext and
decrypts only those 6 bits (two-step `fire` → `resolveShot`). The bot's target
is chosen from public state only with onchain `FHE.rand` (neighbour targeting
after a hit, 4 uniform hunt draws otherwise) and is verified the same way.
Public shot history is 100-bit masks. Endgame reveal is gated on
`STATUS_FINISHED` and is the only path that ever decrypts ship cells.

## Test results [v1]

`npx hardhat test` — **10 passing, 0 failing, ~30s** (mock mode, 30 Nov 2026):

1. Creates a game in PLACING status.
2. Deploys valid fleets → ACTIVE.
3. Player can user-decrypt their own board, and it is a valid fleet (straight, contiguous, in-bounds, no overlaps).
4. A stranger cannot read the player's board handles.
5. `revealBoards` reverts mid-game.
6. Out-of-turn, duplicate and out-of-bounds shots revert.
7. 10 full rounds end-to-end (player + bot).
8. `abandonGame` works for the player, blocked on finished games.
9. Full game to a win + reveal afterwards (revealed player cells match the user-decrypted board; every player hit is in the revealed bot fleet).
10. Gas + HCU measurement per function.

## Measured gas/HCU [v1] (mock)

See `docs/GAS.md`. Headlines: `fire` 1.96M gas / 6.07M HCU (heaviest call,
~30% of an inferred ~20M per-tx limit); `botFire` 1.60M gas / 3.66M HCU;
`resolveShot`/`resolveBotShot` 0 HCU; `deployFleet` 3.02M HCU;
`resolvePlacement` up to 5.97M HCU. A whole fleet in one tx was tried first
and reverts with `HCUTransactionLimitExceeded` — per-ship placement is the
measured fix.

## Known limitations [v1] (honest list)

1. **Placement is slow on Sepolia by construction.** ~10–20 onchain steps
   (tx + public decrypt each) per game for Auto Deploy. The frontend must
   auto-drive it with per-ship progress; the video should time-lapse it.
2. **Mock HCU ≠ Sepolia HCU.** Re-measure on Sepolia before submitting.
   `fire` at 6.07M HCU has margin, but Sepolia pricing must be confirmed live.
3. **Placement bias ≤0.25%** (rem mapping) and **bot hunt bias ~0.05%** —
   documented in the contract and README, not hidden. Overlap rejection is
   unbiased.
4. **Two-step shots are inherent to FHEVM 0.11** (async public decrypt):
   4 txs per round (player fire/resolve + bot fire/resolve), each with
   ~4–9s decrypt latency on Sepolia. A full game to 17 hits takes a while;
   judges play a few rounds, not necessarily a whole game, in the demo.
5. **Bot is one difficulty level**, random hunt + neighbour targeting. It is
   beatable and not very smart; that is the locked scope.
6. **No player placement, no 2-player, no stakes** — locked out by Jake.
7. **A stuck pending shot** (fire called, resolve never called) blocks the
   game until *anyone* calls the resolve function. It is permissionless, so
   the frontend (or anyone) can always unstick it, but there is no onchain
   timeout for pending resolves. Worth a frontend retry loop.
8. **No Sepolia smoke test yet** — the contract has only run in mock mode.
   Real relayer latency, KMS signatures and HCU pricing are unverified live.

## What is next [v1] (in order — superseded by the v2 list above)

1. **Jake:** approve Sepolia deploy + provide a funded Sepolia wallet
   (test ETH) and confirm the deployer address.
2. Deploy to Sepolia (`npm run deploy:sepolia`), verify on Etherscan, record
   the address, re-measure HCU on Sepolia, smoke-test a full vs-Bot game
   live (placement → shots → sunk → win → reveal).
3. Frontend in the "Battle At Sea" pirate style (dark wood + rope frame,
   parchment/map background, turquoise sea tiles, wooden galleons,
   Auto Deploy / Start buttons) — reference:
   `~/workspace/user/media_library/image/IMG_2248.jpeg`.
4. Jake records the 3-minute real-person video pitch; draft the X post.
5. Submit via the Zama form before 14 Dec 2026, 23:59 AOE.

## Files [v1]

- [contracts/ConfidentialBattleship.sol](sandbox://workspace/zama-battleship/contracts/ConfidentialBattleship.sol)
- [test/ConfidentialBattleship.ts](sandbox://workspace/zama-battleship/test/ConfidentialBattleship.ts)
- [scripts/deploy.ts](sandbox://workspace/zama-battleship/scripts/deploy.ts)
- [docs/DESIGN_PLAN.md](sandbox://workspace/zama-battleship/docs/DESIGN_PLAN.md)
- [docs/README.md](sandbox://workspace/zama-battleship/docs/README.md)
- [docs/GAS.md](sandbox://workspace/zama-battleship/docs/GAS.md)
- [docs/BUILD_REPORT.md](sandbox://workspace/zama-battleship/docs/BUILD_REPORT.md)
