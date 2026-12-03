# Gas / HCU measurements

## v4 LIVE on Sepolia — measured 3 Dec 2026 (CURRENT)

Full game 1 on `0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840`
(`scripts/smoke-sepolia-v4.ts`, log `deployments/smoke-v4.log.jsonl`).
Bot won 7–5 in 6 rounds; 23 txs incl. retries after 2 transient failures
(a reverted `resolveSalvo` and a bot-hunt redraw miss, both recovered by
the script's retry paths). Setup → finish ~7m00s; setup → reveal verified
~8m05s of active game time. Per-round ~70s (v3: ~75s) — the live floor is
Sepolia block time + decrypt latency, which did not change; v4's wins are
responsiveness (optimistic paint, tighter backoff, 750ms polling, snappier
replay), not total time. Public decrypts: 19 calls, avg 4.9s, max 9.5s.
Stake: escrowed 0.001 at setup; bot won, so exactly one `StakeForfeited`
event, 0.001 ETH, pool now 0.021 ETH. (Player-win payout of 0.002 ETH is
covered by the 24 unit tests; it did not trigger live because the bot won.)

| Step | Gas (range, live) |
| --- | --- |
| `createGameAndDeploy` (setup + both fleets + 0.001 ETH stake) | 8,412,756 |
| `fireSalvo` (3 shots) | 3,520,089–4,299,437 |
| `resolveSalvo` (3 hit bits) | 3,921,264–4,124,651 |
| `resolveSalvoRecovered` (retry path) | 996,573–1,581,795 |
| `botFireSalvo` (hunt path) | 3,964,564–3,968,504 |
| `resolveBotSalvo` (3 hit bits) | 423,293–449,651 |
| `revealBoards` | 3,271,379 |
| `confirmReveal` | 646,401 |
| **Game total** | **63,336,378 gas across 23 txs (~0.0095 ETH at Sepolia's ~0.01–0.15 gwei gas prices) + the 0.001 ETH stake forfeited (bot won)** |

Mock `createGameAndDeploy` (with the 0.001 ETH stake): 3,014,313 gas /
11,959,856 HCU — same HCU as v3, +2,144 gas for the stake escrow.
Deploy (contract creation): 28,359,810 gas, block 12263009. Pool seeded
0.02 ETH (`fundPool`).

## v3 LIVE on Sepolia — measured 2 Dec 2026 (superseded by v4, 3 Dec 2026)

Full game 1 on `0x64186b68eeE6A8b5DD32664dCbEF1f84e437AdE4`
(`scripts/smoke-sepolia-v3.ts`, log `deployments/smoke-v3.log.jsonl`).
9 rounds, bot won 7–6, smart targeting. **11m17s wall-clock end-to-end**
(first `createGameAndDeploy` tx to final reveal verification) — down from
~18 min on v2. Setup is 1 tx; 5 rounds were merged (3 txs each), 4 were hunt
(4 txs each); 34 txs total, 0 sunk-check txs. Live HCU matches mock exactly
on every FHE call.

| Function | Gas (live Sepolia) | HCU (live) | HCU (mock) | Notes |
|---|---|---|---|---|
| `createGameAndDeploy` | 8,404,612 | 11,959,856 | 11,959,856 | Create + both fleets in ONE tx. Live gas ~2.8× mock (cold storage); HCU exact |
| `fireSalvo` | 3,519,975–4,299,327 | 3,579,480 | 3,579,480 | 9 salvos; first was 4,299,327 (cold storage) |
| `resolveSalvo` | 987,723–4,125,365 | 0–3,579,480 | 0–3,579,480 | 3,579,480 in merged targeted mode (bot's fire inside); 1,809,096 in hunt mode |
| `botFireSalvo` | 3,964,420–3,968,444 | 3,579,480 | 3,579,480 | Hunt mode only (4 rounds) |
| `resolveBotSalvo` | 412,756–434,858 | 0 | 0 | |
| `revealBoards` | 3,271,335 | 0 | 0 | Same as v2 live |
| `confirmReveal` | 646,319 | 0 | 0 | Same as v2 live |
| Deploy (contract creation) | 26,523,780 | — | — | Block 12256281 |

Whole game: **83,531,854 gas**, **0.0054817 ETH** by balance delta
(deployer 0.050979540 → 0.045497836 ETH; gas price was higher than during
the v2 game, which cost 0.00040273 ETH). Balance after the game:
**0.045497836 ETH**. Two transient `execution reverted` failures
mid-game (relayer lag / stale read) auto-recovered via the retry paths —
the game finished cleanly.

## v2 LIVE on Sepolia — measured 30 Nov 2026 (superseded by v3, 2 Dec 2026)

Full game 1 on `0x1353584242De026069643e510C577C3f88A31BfC`
(`scripts/smoke-sepolia-v2.ts`, log `deployments/smoke-v2.log.jsonl`).
HCU via `fhevm.computeTransactionHCU(receipt)` (`globalHCU`); gas is the
Sepolia receipt gas used. **Live HCU matches mock exactly on every FHE call**
— mock HCU turned out to be a reliable predictor here.

| Function | Gas (live Sepolia) | HCU (live) | HCU (mock) | Notes |
|---|---|---|---|---|
| `createGame` | 139,667 | 0 | 0 | |
| `deployFleet` (player) | 4,693,120 | 5,979,928 | 5,979,928 | Whole fleet, 1 tx, 0 decrypts |
| `deployFleet` (bot) | 3,900,578 | 5,979,928 | 5,979,928 | Same HCU; less gas (no `allow(player)`) |
| `fireSalvo` | 3,519,953–4,299,305 | 3,579,480 | 3,579,480 | 9 salvos; first was 4,299,305 (cold storage) |
| `resolveSalvo` | 411,065–1,581,491 | 0–1,809,096 | 0–1,809,096 | 1,809,096 in hunt mode (bot hunt draws); 0 in targeted mode |
| `checkSunk` | 441,656–833,377 | 0 | 0 | |
| `resolveSunk` | 378,137–394,637 | 0 | 0 | |
| `botFireSalvo` | 3,635,033–3,968,399 | 3,579,480 | 3,579,480 | Hunt slightly more gas than targeted |
| `resolveBotSalvo` | 410,541–421,271 | 0 | 0 | |
| `revealBoards` | 3,271,335 | 0 | 0 | Live gas is ~4× mock (792,393) — cold storage writes on first reveal |
| `confirmReveal` | 646,331 | 0 | 0 | Live gas ~3.3× mock (195,792) — same reason |
| Deploy (contract creation) | 24,511,589 | — | — | Block 12243283 |

### Live decrypt latency (publicDecrypt, relayer SDK 0.4.1)

30 public-decrypt calls in the game: **avg 5.1s, min 3.1s, max 19.5s**.
The first call took 19.5s over 3 attempts (relayer lag right after the tx —
"Handle … is not allowed for public decryption" on attempts 1–2, then
success); one other call needed 2 attempts. All other calls succeeded on
attempt 1 in 3.1–9.0s. Lesson confirmed: a mined receipt does NOT mean a
handle is decryptable yet — retry with backoff, never fail on attempt 1.

### Live full-game wall-clock (Sepolia, 30 Nov 2026)

Game 1: 9 rounds, player won 7–5, smart targeting (parity scan + neighbour
follow-up). **17m57s wall-clock end-to-end** (first `createGame` tx to final
reveal verification), of which ~15m50s was active script time across 3 runs
(the game was interrupted twice by public-RPC `HeadersTimeoutError` crashes
and resumed from on-chain state — see `docs/BUILD_REPORT.md`).

| Phase | Live time |
|---|---|
| Placement (`createGame` + 2× `deployFleet`) | ~24s (12.8s + 12.3s + 11.6s per tx), 0 decrypts |
| Player salvo (fire + resolve incl. decrypt) | ~28s avg (17.9–35.1s) |
| Bot move (fire + resolve incl. decrypt) | ~31s avg typical (17.7–36.6s; two early moves 55–66s incl. sunk checks + crash recovery) |
| Lazy sunk check (check + resolve incl. decrypt) | ~15–48s per check (6 checks done, live game 30 Nov 2026 — rounds no longer run this; sunk is derived locally now) |
| Reveal (`revealBoards` + decrypt + `confirmReveal`) | ~40s |
| **Full game, lean (no sunk checks — now the standard round)** | **~12–13 min projected** from the measured per-move times |
| **Full game, as played (with sunk checks + 2 crash-resumes)** | **~18 min** |

**The ~2–3 min target was NOT met, and the ~3.5–7 min projection was
optimistic.** Sepolia tx inclusion (6–45s per tx on the public RPC) +
decrypt latency (~5s each) dominate; the contract is not the bottleneck. A
frontend must show per-move progress and tolerate slow inclusion, and the
demo video should time-lapse the middle rounds. (For comparison, v1's
Sepolia smoke test measured a round at ~30–40s — a v2 round is the same
shape, ~60s with both salvos, so v2 is ~2× faster per hit than v1, but
Sepolia itself is slow.)

### Live cost

Whole game: **91,162,864 gas** (all txs: 9 player salvos, 8 bot salvos,
6 sunk checks, placement, reveal). **0.00040273 ETH** by balance delta
(deployer 0.039083665 → 0.038680935 ETH; deploy itself was a further
0.000000000245 ETH). Balance after the game: **0.038680935 ETH**. (Receipt
`gasPrice` fields from the public RPC read 10 wei, which is not credible
against the balance delta — the delta is the ground truth.)

## v2 (FAST) — measured 30 Nov 2026 (mock mode)

Hardhat mock mode (`@fhevm/solidity 0.11.1`, `@fhevm/hardhat-plugin 0.4.2`).
HCU via `fhevm.computeTransactionHCU(receipt)` (`globalHCU`). Gas is the mock
Hardhat gas used. **Mock HCU is an indication, not a guarantee — re-measure on
Sepolia before submitting.** The per-tx HCU limit on Sepolia is ~20M by
inference (the smuggling game, a Season 5 entrant, measured its heaviest tx at
444,096 HCU ≈ 2.2% of the limit).

| Function | Gas (mock) | HCU (mock) | Notes |
|---|---|---|---|
| `createGame` | 50,447 | 0 | No FHE ops. |
| `createGameAndDeploy` | 3,012,169 | 11,959,856 | Create + both fleets in ONE tx. 2× `deployFleet` HCU; ~60% of an inferred ~20M per-tx limit. Slightly cheaper in gas than the three separate calls (3,147,890). |
| `deployFleet` (player) | 1,649,929 | 5,979,928 | Whole fleet (3 ships) in ONE tx. Heaviest single-fleet call, ~30% of an inferred ~20M limit. |
| `deployFleet` (bot) | 1,430,202 | 5,979,928 | Same HCU; less gas (no `allow(player)` per cell). |
| `fireSalvo` | 1,760,246 | 3,579,480 | 3 shots: 21 cell eq (each computed once, reused for hit + counters) + 9 selects + 3 sunk eq. |
| `resolveSalvo` | ~419,000–439,000 | 1,809,096 | Hunt mode: includes the 3 bot hunt draws (`rand`+`rem`+public-decryptable). Targeted mode ≈ 0 HCU (no FHE ops in target prep). Rest is `checkSignatures` + plaintext state. |
| `checkSunk` | 216,248 | 0 | Only `makePubliclyDecryptable` (0 HCU in mock) + plaintext state. |
| `resolveSunk` | ~104,000 | 0 | Only `checkSignatures` + plaintext state. |
| `botFireSalvo` (hunt) | 1,721,520 | 3,579,480 | Same shot computation as `fireSalvo` vs the player fleet. Targeted mode is the same minus `checkSignatures`. |
| `resolveBotSalvo` | ~122,000–143,000 | 0 | Only `checkSignatures` + plaintext state. |
| `revealBoards` | 792,393 | 0 | 14× `makePubliclyDecryptable` (0 HCU in mock). |
| `confirmReveal` | 195,792 | 0 | Only `checkSignatures` + plaintext state. |

### Placement HCU: div/rem vs comparison split (measured)

The first v2 draft split the placement index with plaintext `div`/`rem`
(`rowOffset = idx/(7-L)`, `col = idx%(7-L)`, …). `deployFleet` measured
**9,141,640 HCU**. The shipped version splits with comparisons + `FHE.select`
(`idx<span ? row 0 : row 1`, `col = idx` or `idx-span`; vertical `col = idx`,
row 0) — the EXACT SAME uniform mapping, verified by the fleet-validity
tests (5 random fleets, zones/straightness/contiguity all asserted) — and
`deployFleet` dropped to **5,979,928 HCU (−35%)**. FHE div/rem are the most
HCU-expensive ops in placement; the split only ever needs a 2-way row
decision plus a subtract.

### Per-round cost (player salvo + bot salvo)

- 4 onchain txs per round: `fireSalvo` (~3.58M HCU) + `resolveSalvo` (0–1.81M
  HCU depending on bot target mode) + `botFireSalvo` (~3.58M HCU) +
  `resolveBotSalvo` (0). Each tx is individually under the per-tx limit with
  margin; the cost is *time* (Sepolia block time + public-decrypt latency,
  ~4–9s per decrypt), not HCU. Measured in the Playwright browser test
  (2 Dec 2026): a sinking round is exactly these 4 txs.
- No sunk-check txs during rounds any more (2 Dec 2026): the frontend
  derives sunk locally from the public hit history, so a hitting round no
  longer adds `checkSunk` + `resolveSunk` (2 txs + 1 decrypt, ~15–48s each
  on the live game). The contract functions stay for a manual re-check.

### Mock timing (measured 30 Nov 2026)

Full games played with smart targeting (parity scan + neighbour follow-up,
public state only) in the timing test (`test/ConfidentialBattleship.ts`,
"times a full smart-targeting game"):

| Run | Rounds | Winner | Player hits | Bot hits | Wall-clock |
|---|---|---|---|---|---|
| 1 | 6 | bot | 5 | 7 | 1.3s |
| 2 | 7 | bot | 5 | 7 | 2.4s |
| 3 | 9 | player | 7 | 5 | 2.3s |
| 4 | 10 | player | 7 | 6 | 2.5s |
| 5 | 8 | player | 7 | 3 | 2.1s |

Per-phase (typical): player salvo (fire + resolve incl. public decrypt)
~75–165ms/round (avg ~100ms); bot move (botFire + resolve incl. decrypt)
~80–170ms/round, with occasional ~350–420ms rounds (mock decrypt variance).
Setup: one `createGameAndDeploy` tx instead of three (`createGame` +
2× `deployFleet`) — measured 3,012,169 gas / 11,959,856 HCU in mock (see
table above). Live numbers for the combined tx will be measured when the
v3 contract is deployed; the v2 live placement time (~24s for 3 txs)
shrinks to a single tx inclusion.

**Sepolia projection (honest, not a measurement):** a v2 round has the same
shape as a v1 round (4 txs + 2 public decrypts), and v1's Sepolia smoke test
measured a round at ~30–40s. A v2 game is placement (2 txs, ~15–30s) +
typically 6–10 rounds × ~30–40s + reveal (2 txs + 1 decrypt, ~20–30s) ≈
**~3.5–7 min on Sepolia**, vs v1's ~11–14 min (placement ~2 min + 17+
rounds). The "~2–3 min" target is best-case only (6-round game, fast
inclusion/decrypts). Re-measure live on Sepolia before submitting.
(v3 changes only the setup: one `createGameAndDeploy` tx instead of three,
so placement is a single inclusion rather than ~15–30s of three.)

---

## v1 measurements (SUPERSEDED 30 Nov 2026 — kept for history)

Measured 30 Nov 2026, Hardhat mock mode (`@fhevm/solidity 0.11.1`, `@fhevm/hardhat-plugin 0.4.2`).
HCU via `fhevm.computeTransactionHCU(receipt)` (`globalHCU`). Gas is the mock
Hardhat gas used. **Mock HCU is an indication, not a guarantee — re-measure on
Sepolia before submitting.** The per-tx HCU limit on Sepolia is ~20M by
inference (the smuggling game, a Season 5 entrant, measured its heaviest tx at
444,096 HCU ≈ 2.2% of the limit).

| Function | Gas (mock) | HCU (mock) | Notes |
|---|---|---|---|
| `createGame` | 50,367 | 0 | No FHE ops. |
| `deployFleet` (ship 1) | ~695,000 | 3,016,098 | One ship: rand + mapping + 0 overlap eq. |
| `resolvePlacement` | 362,000–1,577,000 | 160–5,968,226 | 160 = final commit (no redraw). Max = redraw + next-ship generation. |
| `fire` | 1,960,000 | 6,068,352 | Heaviest call: 17 eq + 5×(counters/sunk) + bot target preview. ~30% of a ~20M limit. |
| `resolveShot` | 131,000–185,000 | 0 | Only `checkSignatures` + plaintext state. |
| `botFire` (hunt) | 1,595,000 | 3,656,224 | Same shot computation vs the player fleet. |
| `resolveBotShot` | ~131,000 | 0 | Only `checkSignatures` + plaintext state. |

## What was tried and failed [v1]

- **Whole fleet in one tx:** reverts with `HCUTransactionLimitExceeded` in mock
  mode (136 pairwise `FHE.eq` + mapping ops). That is why placement is one ship
  per transaction (worst case 30 pairwise eq for the last ship).
- **Placement attempts:** a fleet takes ~6–10 `resolvePlacement` calls in mock
  runs (overlap rejection is the main failure mode now that the range draw is
  rem-mapped; the range itself is always valid). On Sepolia each attempt is one
  tx + one public decrypt, so Auto Deploy is ~10–20 onchain steps per game.
  The frontend must auto-drive this with per-ship progress UI.

## Per-round cost (player + bot) [v1]

- 4 onchain txs per round: `fire` (~6.07M HCU) + `resolveShot` (0) +
  `botFire` (~3.66M HCU) + `resolveBotShot` (0). Each tx is individually
  under the per-tx limit with margin; the cost is *time* (Sepolia block time
  + public-decrypt latency, ~4–9s per decrypt), not HCU.
