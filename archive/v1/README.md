# Archive — Confidential Battleship v1 (superseded)

**v1 was the 10×10 version, superseded by v2 (FAST, 6×6) on 30 Nov 2026.
Do not deploy v1. Do not edit these files. They are kept verbatim so the
v1 history (and its Sepolia deployment) stays auditable.**

## v1 at a glance

- Board 10×10, 100 cells; classic 5-ship fleet, 17 cells
  (Carrier 5, Battleship 4, Cruiser 3, Submarine 3, Destroyer 2).
- Placement: one ship per transaction, overlap checked on ciphertext and
  reduced to one publicly decrypted validity `ebool` (rejection sampling);
  rem-mapping bias ≤0.25% (documented).
- Shots: one cell per `fire()` tx, hit + 5 sunk bits publicly decrypted
  per shot; 4 txs per round (player fire/resolve + bot fire/resolve).
- Win: all 5 enemy ships sunk (sunk bitmask 31).
- Bot: targeted neighbour (encrypted index) or 4 uniform hunt draws.
- Endgame reveal: all 34 cells, gated on FINISHED.

## v1 Sepolia deployment (do NOT reuse)

- Contract: `0x18F13AEa969c0692d2200B12326a0dB40Af888e7`
- Deploy tx: `0xa985292a916b604bfcf2f691314eaabeffd9155e44f477213fe1aec974acc753`
- Deployer wallet: `0x133aa08b90246344227cF0ba546beb471A406A8e`
- Deployed 30 Nov 2026. Smoke test was slow (decrypt ~7s avg,
  round ~30–40s, placement ~2 min) and kept failing on bot placement /
  phase errors — that is why v2 exists.

## Why v2 supersedes v1 (30 Nov 2026)

- 6×6 board, 3 ships (3,2,2 = 7 cells to win) — fewer cells to find.
- Placement by zone construction: whole fleet in ONE tx, ZERO placement
  decrypts, no overlap check (impossible by construction).
- Salvo: 3 shots per tx, only 3 hit bits publicly decrypted.
- Sunk is lazy and cosmetic (win is by hit count 7), checked only when asked.
- Bot targets: plaintext neighbours in targeted mode (no decrypt needed),
  3 hunt draws otherwise.
- Target: full game ~2–3 min in mock (see `docs/DESIGN_PLAN.md` v2 section).

## Files

- `ConfidentialBattleship.sol` — v1 contract, verbatim copy of
  `contracts/ConfidentialBattleship.sol` as of 30 Nov 2026 (pre-v2).
- `ConfidentialBattleship.test.ts` — v1 test suite, verbatim copy of
  `test/ConfidentialBattleship.ts` as of 30 Nov 2026 (pre-v2).
- v1 docs are preserved in `docs/` with their sections marked v1/superseded;
  see `docs/BUILD_REPORT.md` (v1 sections) and `docs/GAS.md` (v1 table).
