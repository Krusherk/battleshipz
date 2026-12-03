# Confidential Battleship — Contract & Onchain Design Plan

**Status: v4 STAKE — DEPLOYED on Sepolia 3 Dec 2026 (contract 0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840, pool seeded 0.02 ETH). Frontend live at https://battleshipz.vercel.app. No submission yet.**
**Date:** 3 Dec 2026 (v4 built + deployed; v3 2 Dec 2026, v2 30 Nov 2026, v1 30 Nov 2026 — all superseded, see below)
**Bounty:** Zama Developer Program Mainnet Season 5 — Confidential Gaming. Deadline 14 Dec 2026, 23:59 AOE. Prize 5,000 cUSDT (1st 2,500 / 2nd 1,500 / 3rd 1,000).
**Source research:** `~/workspace/research_notes/zama-confidential-games-past-20261130-1008/report.md`
**Contract:** `contracts/ConfidentialBattleship.sol` — v4, 24/24 Hardhat tests pass locally (mock mode).
**Build report:** `docs/BUILD_REPORT.md` — versions, test results, measured gas/HCU, limitations, next steps.
**Gas/HCU:** `docs/GAS.md`

---

## v4 (STAKE) — locked design, 3 Dec 2026 (CURRENT)

v4 supersedes v3 (2 Dec 2026, single-tx setup + merged targeted bot move +
local sunk). Game rules are UNCHANGED: 6×6, 3 ships (3,2,2 = 7 hits to win),
zone placement, salvo of 3, vs Bot only, reveal after game over. v4 adds the
stake and the speed work below; nothing else moves.

### The stake — the point of the game

- **Fixed stake 0.001 ETH per game** (`STAKE_AMOUNT`). `createGameAndDeploy`
  is payable and reverts (`IncorrectStake`) unless `msg.value` is exactly
  0.001 ETH. The stake is escrowed in the contract at setup; the game
  records `stakePlaced`. Games made via the legacy `createGame()` path carry
  no stake and settle nothing.
- **Win: the player is paid 0.002 ETH** (`WIN_PAYOUT` = stake back + 0.001
  reward from the house pool). **Lose: the 0.001 stake goes to the pool.
  Abandon: the stake is forfeited to the pool.** `fundPool()` (deployer
  only) seeds the pool; v4 launched with 0.02 ETH in it.
- **Empty pool: the player still gets the stake back.** The reward is
  capped at the pool balance (`min(0.001, housePool)`), so the payout is
  stake + whatever reward the pool can cover — never less than the stake.
- **Safety.** Checks-effects-interactions: the game is marked FINISHED and
  `stakeSettled` is set BEFORE any ETH moves, so a stake pays out at most
  once and a reentrant call cannot re-settle it. The payout goes to the
  player address on the game record only. There is no withdraw function
  and no drain path: pool ETH only ever leaves via a win payout, capped at
  the 0.001 reward per game. Events: `StakePlaced`, `Payout`,
  `StakeForfeited`, `PoolFunded`.
- **Why the stake matters.** With money on the line, public fleets would
  let either side snipe every ship and always win — the game only works
  because the fleets are encrypted. The stake is what makes the
  confidentiality load-bearing instead of decoration. That is the pitch.
- **Demo: virtual ZAMA.** No wallet, no chain: the demo starts with 100
  ZAMA, stakes 10 per battle, win pays 20 back, loss loses the 10. The
  balance lives in `localStorage`; at 0 it tops back up to 100 with a
  note. The title screen says it plainly: "Stake ZAMA. Win the battle.
  Nobody can peek at your fleet."

### Speed (v4) — every real speedup, no faked number

- **Optimistic UI.** The player's hit/miss paints on the board the moment
  the 3 hit bits are publicly decrypted, before the resolve tx confirms;
  same for the bot's salvo. The next chain read overwrites the view with
  the truth, and a failed salvo re-reads state before giving up, so a
  failed optimistic update can never stick.
- **Tighter decrypt backoff.** `publicDecryptWithRetry` now waits
  3s/6s/9s then 12s cap (was 5s/10s/15s…). The relayer lag is usually
  5–20s, so the old steps wasted most of a round waiting between attempts
  that would already have succeeded.
- **Polling 750ms** (was 1000ms) in `waitForState`. The smoke script polls
  every 1s (was 3s) and uses the same tighter decrypt backoff.
- **Bot replay 200ms per shot + 400ms hold** (was 800ms + 1000ms) in live
  and demo; demo setup/fire/reveal sleeps cut to 100–200ms (were
  400–1200ms). Still shot by shot and visible, just snappier.
- **Honest floor.** A live Sepolia game is still bounded by block time
  (~12s) and decrypt latency (2 decrypts per round): v3 measured 11m17s
  for a full game. v4 does not change the tx structure, so the live time
  will be in the same range — faster to *see* (optimistic paint) and
  faster between steps, not 100x faster. The number is measured in the
  smoke test, not claimed.

---

## v2 (FAST) — locked design, 30 Nov 2026 (superseded by v3, 2 Dec 2026; v4, 3 Dec 2026)

v2 supersedes v1 (10×10, 17 cells, Sepolia `0x18F13AEa969c0692d2200B12326a0dB40Af888e7`).
v1's Sepolia smoke test was slow (decrypt ~7s avg, round ~30–40s, placement
~2 min) and kept failing on bot placement / phase errors. v2 is a ground-up
rewrite for speed; the contract/file name is unchanged so the deploy script
and frontend keep working, but the functions are salvo-based. v1 is archived
verbatim in `archive/v1/` and its sections below are marked v1/superseded.

### v2 at a glance

- **Board 6×6, 36 cells** (cell = row*6+col, row/col 0–5). **3 ships per
  fleet, lengths 3,2,2 = 7 cells to win.** Ship starts in the fleet array:
  ship0 start0 len3, ship1 start3 len2, ship2 start5 len2.
- **Placement: ZONE by construction, NO per-ship decrypt, NO overlap check.**
  Zones are row bands: ship0 rows 0–1, ship1 rows 2–3, ship2 rows 4–5. One
  ship per zone, so ships cannot overlap or leave the board by construction.
  `deployFleet(gameId, isBot)` generates ALL 3 ships in ONE transaction,
  zero placement decrypts, sets `committed=true`, hit counts to encrypted 0.
- **Single-transaction setup (2 Dec 2026):** `createGameAndDeploy()` creates
  a game AND deploys both fleets in ONE call — one wallet popup for setup
  instead of three (`createGame` + `deployFleet` x2). It is just
  `_createGame()` + `_deployFleet(player)` + `_deployFleet(bot)` composed
  internally (internal calls preserve `msg.sender`, so the `NotPlayer`
  check still works); it emits the same events the separate calls would
  (`GameCreated`, then `FleetsDeployed`) and ends with status ACTIVE.
  `createGame()` and `deployFleet()` remain as thin wrappers with identical
  behaviour. The player's own-fleet decrypt is NOT part of setup: it needs
  an EIP-712 signature, which cannot go inside a transaction, so the
  frontend shows the fleet only when the player taps "Show my ships".
  (v3 — not yet deployed; live contract is still the v2 address.)
- **Shots: SALVO, 3 shots per turn in ONE tx.** `fireSalvo(gameId, uint8[3])`
  validates phase PLAYER_TURN, distinct cells, 0–35, unfired (public masks as
  `uint64`, bit i = cell i). Computes 3 hit ebools (each OR over 7 fleet
  cells, `FHE.eq`), updates per-ship hit counts with `FHE.select` per shot
  per ship (3×3 updates, fixed length), stores sunk ebools (from
  `FHE.eq(hitCount, len)`) ENCRYPTED in storage — NOT publicly decryptable
  here. Makes ONLY the 3 hit bits publicly decryptable. Phase →
  PLAYER_RESOLVING. `resolveSalvo(...)` verifies 3 handles, `checkSignatures`,
  applies masks/hit counts; if playerHits==7 → FINISHED (winner player), else
  phase=BOT_TURN and bot targets are prepared in the same call.
  Bot salvo is the same flow (`botFireSalvo` / `resolveBotSalvo`), bot targets
  the PLAYER fleet, botHits==7 → FINISHED (winner bot).
  **Merged targeted bot fire (2 Dec 2026):** when the prepared targets are
  targeted mode (deterministic plaintext neighbours — no decrypt needed),
  `resolveSalvo` fires the bot's salvo in the SAME tx via the shared
  `_fireBotSalvo` internal (same computation as `botFireSalvo`: 3 hit bits
  on ciphertext, only those bits publicly decryptable, pending salvo
  isBot, phase straight to BOT_RESOLVING). The frontend then skips
  `botFireSalvo` and goes straight to decrypting the bot's hit bits; it
  reads the targets for the replay via `getBotTargetHandles`, which stays
  readable until `resolveBotSalvo` clears the preview. Hunt mode is
  unchanged: it stops at BOT_TURN because the draws must be decrypted
  offchain before the bot can fire, so `botFireSalvo`/`botPickTargets`
  stay. A targeted round is 3 txs + 2 decrypts; a hunt round is 4 txs +
  3 decrypts (the extra decrypt is the hunt draws).
- **Bot targeting (public state only, onchain `FHE.rand` for hunt):**
  targeted mode — if there are unresolved bot hits (botHitMask cells whose
  neighbours are unfired), targets = first 3 unfired orthogonal neighbours of
  bot hit cells, in cell order, stored as PLAINTEXT `uint8[3]` (neighbours are
  public, no secret, no decrypt needed). Fewer than 3 neighbours (e.g. a
  corner hit has only 2) are padded with the lowest-numbered unfired cells,
  so the bot always has a full salvo of 3. Hunt mode — no neighbours: draw 3×
  `FHE.randEuint16 rem 36`, make publicly decryptable, store handles; the
  caller decrypts and picks 3 distinct unfired targets from the draws, or
  calls `botPickTargets(gameId)` to redraw if all drawn cells are
  fired/duplicates. `botFireSalvo` verifies targets match the preview
  (targeted: equal stored plaintext targets, no proof needed; hunt: each
  target among the decrypted draws, verified with `checkSignatures`).
- **Lazy sunk:** `checkSunk(gameId, isBotFleet)` + `resolveSunk(...)` are
  separate permissionless functions, callable only in PLAYER_TURN or BOT_TURN
  phases (or after FINISHED — never while a salvo is resolving). `checkSunk`
  makes the 3 stored sunk ebools for that fleet publicly decryptable;
  `resolveSunk` verifies handles + `checkSignatures`, sets sunk-mask bits and
  emits `ShipSunk` for NEWLY sunk ships only. Sunk is cosmetic for the win
  (win is by hit count 7), so a game can finish without a sunk check.
  The frontend does NOT call them during rounds any more (2 Dec 2026): it
  derives sunk locally from the public hit history (`sunkMaskFromHits` in
  `frontend/src/lib/game.ts` — zones are public row bands with one ship
  each, so hits-in-a-zone == that ship's length means sunk). A hitting
  round used to cost 6 txs + 3 decrypts (fire + resolve + checkSunk +
  resolveSunk + botFire + resolveBot); with the sunk checks dropped it
  cost 4 txs + 2 decrypts, and with the merged targeted bot fire (above)
  a targeted round now costs 3 txs + 2 decrypts (a hunt round: 4 txs +
  3 decrypts, the extra decrypt being the hunt draws), measured in the
  Playwright browser test. `checkSunk`/`resolveSunk` stay
  on the contract for a manual re-check, and the contract tests still
  cover them.
- **Endgame:** `revealBoards(gameId)` reverts unless FINISHED, marks all 14
  cells (7+7) publicly decryptable; `confirmReveal` verifies 14 handles +
  signatures, stores revealed cells. No admin peek, no mid-game reveal.
- **Abandon/expiry:** player may abandon any time before finish; anyone after 24h.
- **ACL after every write, fixed-length loops, no `if` on ebool, no early
  exits on encrypted values.** ZamaEthereumConfig, `@fhevm/solidity 0.11.1`,
  relayer SDK 0.4.1, Hardhat template 0.4.1 — versions verified in
  `package.json`, not upgraded.
- **Public state:** `getPublicState` returns status/phase/player/playerHits/
  botHits/sunk masks/winner/revealed/fired+hit masks as `uint64`.
  `getOwnCells` returns player fleet handles (player only).
  `getPendingSalvoHandles` returns 3 hit handles. `getBotTargetHandles`
  returns targeted flag + plaintext targets + hunt handles. `getRevealedCells`
  / `getRevealHandles` as in v1 but 14 cells.
- **Events:** GameCreated, FleetsDeployed, SalvoFired, SalvoResolved,
  ShipSunk, GameFinished, BotTargetReady, BoardsRevealRequested,
  BoardsRevealed, GameAbandoned.

### Zone layout + the honest tradeoff

| Ship | Length | Zone (rows) | Orientations |
|---|---|---|---|
| ship0 | 3 | 0–1 | horizontal only (a len-3 ship cannot fit vertically in a 2-row zone) |
| ship1 | 2 | 2–3 | horizontal or vertical |
| ship2 | 2 | 4–5 | horizontal or vertical |

Zone membership is PUBLIC BY DESIGN. An attacker knows ship0 is somewhere in
rows 0–1, ship1 in rows 2–3, ship2 in rows 4–5 — but NOT the exact cells,
which stay encrypted. The zone layout is the price of placement with zero
decrypts (v1 hid the zone but paid ~10–20 placement tx+decrypt steps per
game). Both fleets use the same zones, so neither side has an advantage.

### Placement generation (per ship, `_generateShip`)

Total valid placements = horizCount + vertCount, where
horizCount = 2*(7−L), vertCount = L≤2 ? 6*(3−L) : 0. So L=3: total 8 (all
horizontal), L=2: total 16 (10 horiz + 6 vert). Draw
r = `FHE.rem(FHE.randEuint16(), uint16(total))`. **Totals 8 and 16 are powers
of two, so the rem mapping is UNBIASED** (65536 divisible by 8 and 16) —
an improvement over v1's ≤0.25% bias. Split r with comparisons + `FHE.select`
(NOT div/rem — see below): isHoriz = r < horizCount; horiz: rowOffset =
idx ≥ (7−L) ? 1 : 0, col = idx − rowOffset*(7−L), row = zoneRowStart+rowOffset,
step=1; vert: col = idx, rowOffset = 0 (a len-2 vertical ship must start on
the zone's top row — the zone is exactly 2 rows tall), step=6.
start = row*6+col; cells[k] = start + step*k. `FHE.select`, no branching on
encrypted values. ACL: `allowThis` every cell, `allow(player)` for the player
fleet only, bot fleet `allowThis`-only.

**Div/rem deviation from the first v2 draft (deliberate, measured):** the
first v2 draft split the index with plaintext `div`/`rem`
(rowOffset = idx/(7−L), col = idx%(7−L), etc.). That compiled and passed
tests, but `deployFleet` measured 9,141,640 HCU — FHE div/rem are the most
HCU-expensive ops in the placement. The comparison-based split computes the
EXACT SAME uniform mapping (horiz: idx<span ⟺ rowOffset 0, col idx; idx≥span
⟺ rowOffset 1, col idx−span; vert: col idx, rowOffset 0 — identical to
div/rem for these ranges) and cut `deployFleet` to 5,979,928 HCU (−35%).
See `docs/GAS.md`.

### Why v2 is faster (measured, mock mode)

| Step | v1 | v2 |
|---|---|---|
| Placement | ~10–20 tx+decrypt steps (~2 min Sepolia) | 2 txs, 0 decrypts |
| Shots per round | 1 per side (4 txs + 2 decrypts) | 3 per side (3 txs + 2 decrypts targeted, 4 + 3 hunt) |
| Rounds to win | 17 hits → ~17+ rounds | 7 hits → typically 6–10 rounds |
| Sunk handling | 5 sunk bits decrypted every shot | lazy, only when asked |
| Full game (mock wall-clock) | — | **1.3–2.5s** (6–10 rounds, smart targeting) |

**Sepolia projection (honest, not a measurement):** mock ≠ Sepolia. v1's
Sepolia smoke test measured a round at ~30–40s (tx inclusion + ~7s public
decrypts, 4 txs + 2 decrypts per round — the same shape as a v2 round). A v2
game is placement (2 txs, ~15–30s) + typically 6–10 rounds × ~30–40s +
reveal (2 txs + 1 decrypt, ~20–30s) ≈ **~3.5–7 min on Sepolia**, vs v1's
~11–14 min projection (placement ~2 min + 17+ rounds). The "~2–3 min" target
is reachable only in a fast game (6 rounds) with fast inclusion/decrypts —
it is a best-case projection, not a measured Sepolia number. The Sepolia
smoke test must re-measure this live before submission.
(v3, 2 Dec 2026: setup is a single `createGameAndDeploy` tx instead of
three, so placement is one inclusion rather than ~15–30s of three.)

### v2 test coverage (15 tests, all passing, ~14s, mock)

`test/ConfidentialBattleship.ts` — create game PLACING; deploy both fleets in
1 tx each with zero decrypts → ACTIVE; `createGameAndDeploy` in ONE tx →
ACTIVE (same events, further `deployFleet` reverts); salvo plays from a game
created via `createGameAndDeploy`; fleet validity by construction for 5
random fleets (user-decrypt own board, assert straight/contiguous/in-bounds,
ships in correct zones, no overlaps); stranger cannot read board; salvo fire
3 distinct cells → resolve 3 hit bits, masks/hits update correctly;
duplicate/out-of-bounds/out-of-turn revert (+ checkSunk blocked while
resolving); bot salvo end-to-end over 5 rounds (bot targets unfired, bot hits
update); bot targeted mode (after a bot hit, next targets are the plaintext
neighbours); lazy sunk (mask stays 0 until checkSunk+resolveSunk, then sets
+ emits ShipSunk once per ship, second check emits nothing new); win at 7
hits + reveal afterwards (revealed cells match user-decrypted board, every
player hit is in the revealed bot fleet); reveal reverts mid-game; abandon
guard (player any time, stranger only after 24h); gas/HCU measurement per
function; full-game timing test with smart targeting (parity scan + neighbour
follow-up) recording wall-clock per phase.

### v2 known limitations (honest list)

1. **Zone membership is public by design** (see table above). Exact cells
   stay encrypted; the tradeoff is documented in the contract, README and here.
2. **`createGameAndDeploy` is the heaviest call: 11,959,856 HCU in mock
   (~60% of an inferred ~20M per-tx limit)**; the two `deployFleet`s inside
   it are 5,979,928 HCU each (~30%). Under the limit with margin, but
   Sepolia HCU pricing must be re-measured live — mock HCU is an
   indication, not a guarantee.
3. **Bot hunt draw bias +0.055%** (rem 36; first 16 cells 1821/65536 instead
   of 1820/65536). Placement draws are unbiased; only the hunt draw has bias.
4. **Mock wall-clock (1.3–2.5s/game) is not Sepolia time.** Sepolia projection
   is ~3.5–7 min (see above); the ~2–3 min target is best-case only.
5. **A stuck pending salvo** (fire called, resolve never called) blocks the
   game until *anyone* calls the resolve function. Permissionless, so the
   frontend (or anyone) can always unstick it, but there is no onchain timeout
   for pending resolves. Same for a pending sunk check whose handles go stale
   after a new salvo — just call `checkSunk` again (nothing is lost, only delayed).
6. **Bot is one difficulty level**, uniform hunt + neighbour targeting with
   lowest-unfired padding. Beatable, not very smart; locked scope.
7. **No player placement, no 2-player, no stakes** — locked out by Jake.
8. **Sepolia smoke test DONE 30 Nov 2026** — full game played live on
   `0x1353584242De026069643e510C577C3f88A31BfC` (player won 7–5, reveal
   verified). Real relayer latency (avg 5.1s/decrypt) and HCU pricing are now
   measured live and match mock. See `docs/BUILD_REPORT.md` / `docs/GAS.md`.
9. **Sepolia smoke test DONE 2 Dec 2026 (v3)** — full game played live on
   `0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4` (bot won 7–6, 9 rounds,
   11m17s). Single-tx setup, 5 merged rounds (3 txs), 4 hunt rounds (4 txs),
   0 sunk-check txs. Reveal, user-decrypt ("Show my ships") and locally
   derived sunk all verified against the revealed boards.

---

## v1 sections (SUPERSEDED 30 Nov 2026 — kept for history; see `archive/v1/`)

## Locked decisions — v1 (Jake, 30 Nov 2026 — superseded by the v2 section above; board/fleet/placement/shot rules below are v1, kept for history)

1. **Board:** 10×10, classic 5-ship fleet, 17 cells (Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2).
2. **Placement:** THE CONTRACT PICKS. Contract-random via `FHE.rand` only (Auto Deploy). No player placement in this version.
3. **Mode:** vs Bot ONLY, so a judge can test solo. No 2-player mode yet.
4. **Stakes:** FREE play. No cUSDT, no entry fee, no ERC-7984 token.
5. **Endgame:** REVEAL both boards at end of game for demo. `revealBoards()` is callable ONLY after the game is finished (winner decided); it reverts mid-game. There is no admin peek and no reveal during play.

**The one sharp decision:** only one bit ever leaves the board during play — hit or miss. Ship positions are never decrypted during play; they are revealed only after the game is over, for demo replay. (This overrides the plan's original "never reveal" recommendation — Jake chose the demo reveal, and the guard is the compromise: the reveal cannot affect play because play is already over.)

---

## 1. Board encoding — sparse encrypted ship cells [v1]

- A fleet is 5 ships, 17 occupied cells. Per fleet: 17 encrypted cell indices (`euint8`, 0–99), plus 5 encrypted per-ship hit counters (`euint8`).
- No 100-cell encrypted grid. A full encrypted board is the known gas trap (Kryphochroma: 32-layer encrypted shuffle ~600M gas vs ~64M for independent draws).
- Public shot history is stored as 100-bit masks (`uint128`): fired / hit masks per side. Coordinates and hit/miss bits are public in Battleship — only positions are secret.
- A plaintext occupancy count (17) is public and harmless — it is the fleet size, known to everyone anyway.

## 2. Fleet placement — contract-random, one ship per transaction [v1]

### Why one ship per transaction (measured, not guessed)
A whole fleet in one tx was tried first: it reverts with `HCUTransactionLimitExceeded` in mock mode (136 pairwise `FHE.eq` + mapping ops in one tx). Per-ship placement is the measured fix: worst case 30 pairwise eq (last ship vs 15 placed cells). Measured per-tx HCU: `deployFleet` 3.02M, `resolvePlacement` up to 5.97M (see `docs/GAS.md`).

### How a ship is drawn (see `_generateShip`)
- For a ship of length L, total valid placements = 20×(11−L) (10 rows × (11−L) cols horizontal + the same vertical).
- A 16-bit draw is mapped into range with `rem(total)`, then split with plaintext `div`/`rem` onto (orientation, row, col). Any mapped value yields a valid straight in-bounds ship.
- **Bias (documented, not hidden):** the rem mapping has bias ≤0.25% (65536 = 546×120 + 16, so for L=5 the first 16 placements get 547/65536 instead of 546/65536, +0.18%; worst case over all lengths +0.25%). This buys roughly half the placement transactions vs drawing r in [0,256) and rejecting r ≥ total (valid only 47–70% of the time). For comparison, Cipher21 documented a 7/16 vs 4/13 ten-value bias; Kryphochroma documented ≤0.2%.
- Overlap is checked only against already-committed ships of the same fleet, on ciphertext, reduced to ONE `ebool`. That bit is made publicly decryptable; the caller submits the clear bit (KMS signatures, `FHE.checkSignatures`) and the contract commits the ship or redraws it. The decrypted bit leaks only "this random ship overlapped / did not overlap" — nothing about where any ship is.
- Flow per side: `deployFleet()` → candidate ship 1 → `resolvePlacement(valid)` → commit or redraw → next ship is generated automatically → … → 5 ships → fleet committed, hit counters initialised to encrypted 0. Both fleets committed → status ACTIVE.
- Placement attempts are capped (60 total per game); exceeding the cap abandons the game. Expected attempts are ~6–10 per fleet in mock runs; on Sepolia each attempt is one tx + one public decrypt, so Auto Deploy is the slowest part of the demo (~10–20 onchain steps). The frontend must auto-drive it with per-ship progress UI.

### Player placement — NOT in this version
Locked out by Jake's decision (contract picks). Full on-ciphertext placement validation remains a stretch goal and is not attempted here.

## 3. Shot resolution — one bit, sunk detection without leaking positions [v1]

1. Player submits a **public** coordinate (0–99). The coordinate is not a secret.
2. Contract computes on ciphertext: `hit = OR over 17 cells of FHE.eq(shot, cell)`. One `ebool`.
3. Per-ship hit counters update with `FHE.select` every shot (all 5 counters, every shot — constant time, no branching on encrypted values). Sunk bits: `FHE.eq(counter, length)` per ship.
4. The hit bit + 5 sunk bits are made publicly decryptable (`FHE.makePubliclyDecryptable`). An offchain relayer public-decrypts them; anyone calls `resolveShot()` with the clear values + KMS proof (`FHE.checkSignatures`). This is the only decryption in a shot.
5. Public state updated: fired/hit masks, hit counts, sunk-ship bitmask (announced by type only — e.g. "Destroyer sunk" — never by position), turn, winner if all 5 ships sunk.
6. Fixed-length loops everywhere an encrypted value is involved. No `if` on an `ebool`; `FHE.select` instead. No early exits on encrypted values.

## 4. Turn order and randomness
- Fixed public order: player shoots first; then bot; repeat. No coin flip needed (player-first is public and fair for a free demo).
- Randomness source: only `FHE.rand` onchain (`randEuint16` for bot targeting, `randEuint16`+rem for placement). No player/server randomness.
- Bot targeting uses the same onchain randomness (see §5).

## 5. Bot opponent — onchain, public state only [v1]

- The bot never sees encrypted state. Its target is chosen from **public** state only: its own fired/hit history, plus onchain `FHE.rand`.
- **Targeted mode** (there is an unresolved bot hit): unfired orthogonal neighbours of bot hit cells, one chosen by an encrypted index (select chain over public candidates). Guaranteed unfired by construction.
- **Hunt mode** (no unresolved hits): 4 uniform draws (`randEuint16 rem 100`, bias 36/65536 ≈ 0.05%); the caller picks the first unfired one. If all 4 were already fired, `botPickTarget()` redraws.
- The target preview is prepared inside `fire()` (the player's shot tx) so no extra randomness call is needed, and is publicly decryptable. `botFire()` verifies the preview with `checkSignatures`, checks the target is unfired in plaintext, then resolves the bot shot exactly like a player shot (hit + sunk bits, two-step resolve).
- **Who pays gas:** whoever calls the bot functions (in practice the player, via the frontend). Documented in the README. Sepolia ETH is free from a faucet; there is no relayer/server paying on anyone's behalf, because that would hide a trusted operator.
- **Difficulty:** one level (checkerboard-style hunt is replaced by uniform hunt + neighbour targeting — see code). Good enough for Season 5.
- **Liveness:** the bot never goes AFK — it moves whenever `botFire()` is called. This is why vs-Bot is the default mode.

## 6. Two-player mode — NOT in this version (locked: vs Bot only)

Deferred. If it is ever added: 10-minute turn timeout, `claimTimeout` win by forfeit, voluntary forfeit, 24h expiry for unjoined games. None of that is in the contract today.

## 7. Stakes — free (locked)

No entry fee, no prize pool, no token. The bounty prize (cUSDT) is paid by Zama to winners — it is not the in-game stake.

## 8. ACL and decryption flows

- After **every** state update that writes an encrypted value: `FHE.allowThis(value)` and, for the player's own fleet cells, `FHE.allow(value, player)`. Bot fleet cells are `allowThis`-only — nobody can user-decrypt them during play.
- Shot result: `FHE.makePubliclyDecryptable` → relayer public-decrypt → `FHE.checkSignatures` on the callback. One hit bit + five sunk bits per shot.
- Own board: user-decrypt only (`getOwnCells()` returns the player's handles; the getter reverts for anyone else).
- Relayer lag (measured in prior games: "not authorized" for 3–6s after a tx): the frontend must retry decryption with backoff. A mined receipt does NOT mean a handle is decryptable yet. One decrypt per shot is the budget.
- Decryption latency budget: public decrypt 4.4–5.5s typical on Sepolia (prior games), occasionally much longer. Design the UX around an async "resolving…" state.

## 9. Gas / timing side channels and other anti-patterns

- Fixed-length loops everywhere an encrypted value is involved (see §3).
- No branching on `ebool`. `FHE.select` only.
- Trivially-encrypted constants (`FHE.asEuint8(0)`) are only used for non-secrets (zero hit counters, padding cells that are never committed).
- No `revealBoard` during play, no admin peek, no owner backdoor. The deployer has no privileged function. `revealBoards()` only works after the game is finished (see §10).
- Shots are one-per-turn, turn-gated, coordinate must be unfired (public mask check); out-of-turn, duplicate and out-of-bounds shots revert. Full public shot history lets any spectator replay the game from events alone.

## 10. Endgame reveal rules (LOCKED: reveal after the game is over)

- `revealBoards(gameId)` reverts unless `status == FINISHED`. It marks all 34 cells (17 player + 17 bot) publicly decryptable and stores the handles.
- `confirmReveal(...)` verifies the KMS signatures, decodes the 34 clear uint8 values, and stores them as public `revealedPlayerCells` / `revealedBotCells`.
- The reveal cannot affect play: play is already over, the winner is already decided, and no further shot depends on the boards.
- Honest note for the judges: this weakens the "cups never opened" story (Blind Cup). The tradeoff is deliberate and Jake's call: a demo replay where the audience can see where the ships were is worth more for this entry than keeping the boards sealed forever. The confidentiality story during play is unchanged — nothing leaks while the game is live.
- The winner screen shows: winner, final hit counts, ships sunk, move-by-move replay (public coordinates + hit/miss), Sepolia tx links, and (after reveal) both boards.

## 11. Sepolia deployment plan [v1 numbers; v2 plan: same steps, re-measure v2 HCU live]

1. **Versions verified (30 Nov 2026, npm registry + official template):** `@fhevm/solidity 0.11.1`, `@fhevm/hardhat-plugin 0.4.2`, `@fhevm/mock-utils 0.4.2`, `@zama-fhe/relayer-sdk 0.4.1`, `hardhat 2.28.6`, Solidity 0.8.27, Node ≥20. These are the official `fhevm-hardhat-template` v0.4.1 pins. The newest `@fhevm/solidity` on npm is 0.13.4 (7 Oct 2026) — deliberately NOT used, because the template/plugin pins 0.11.1 and the stack only works together at specific pins. Re-check before Sepolia deploy in case the template moves.
2. **Local:** Hardhat compile + full test suite — v1 DONE, 10/10 passing (mock mode); **v2 DONE, 13/13 passing (mock mode)**, see `docs/BUILD_REPORT.md`.
3. **Sepolia (NOT DONE — needs Jake):** fund deployer wallet with Sepolia ETH; `npx hardhat vars set MNEMONIC INFURA_API_KEY ETHERSCAN_API_KEY`; `npm run deploy:sepolia` (uses `hre.ethers.deployContract`, NOT hardhat-deploy); verify on Etherscan; record the address in the README + submission checklist. **Deploy v2, NOT v1** (v1 already has a Sepolia deployment at `0x18F13AEa969c0692d2200B12326a0dB40Af888e7` — superseded, do not reuse). Re-measure HCU on Sepolia — mock HCU is an indication, not a guarantee.
4. **Frontend (NOT DONE):** point the frontend at the deployed address; deploy to Vercel (only with Jake's approval); smoke-test a full vs-Bot game on the live demo (Auto Deploy → Start → shots → sunk → win → reveal).
5. **Submission (NOT DONE):** contract address + demo URL + docs + Jake's 3-minute real-person video + X post, via the Zama form. Nothing submitted without Jake's approval.
6. **Timeline (working backwards from 14 Dec):** contract green locally 30 Nov (done); Sepolia deployed + smoke-tested by ~8 Dec; frontend polished + video recorded by ~11 Dec; submission buffer 12–14 Dec.

## 12. Decisions — resolved

| Q | Decision (Jake, 30 Nov 2026) |
|---|---|
| Q1 Placement | Contract-random only (Auto Deploy). No player placement. |
| Q2 Modes | vs Bot only. No 2-player. |
| Q3 Stakes | Free. No cUSDT stakes. |
| Q4 Endgame | Reveal both boards after the game is over, for demo. |
| Q5 Board/fleet | v1: 10×10, classic 5-ship fleet (17 cells). **v2 (current): 6×6, 3 ships 3/2/2 (7 cells).** |
| Q6 Bot difficulty | One level. |
| Q7 Turn timeout | N/A (no 2-player). Game expiry: 24h abandon guard (anyone may abandon a stale game after 24h; the player may abandon any time before it finishes). |
| Q8 Video + X post | Jake records the 3-min pitch himself and posts from his X account (AI video/voice will not be considered). Script/post drafts are a frontend-phase job, not started yet. |
