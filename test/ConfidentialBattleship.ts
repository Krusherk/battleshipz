import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { ethers, fhevm } from "hardhat";
import { ConfidentialBattleship, ConfidentialBattleship__factory } from "../types";
import { expect } from "chai";
import { FhevmType } from "@fhevm/hardhat-plugin";

type Signers = {
  deployer: HardhatEthersSigner;
  player: HardhatEthersSigner;
  stranger: HardhatEthersSigner;
};

// v2 fleet: ship0 len 3 (zone rows 0-1), ship1 len 2 (rows 2-3), ship2 len 2 (rows 4-5).
const SHIP_LENGTHS = [3, 2, 2];
const SHIP_STARTS = [0, 3, 5];
const SHIP_ZONE_ROWS: Array<[number, number]> = [
  [0, 1],
  [2, 3],
  [4, 5],
];

const STATUS_PLACING = 1;
const STAKE = ethers.parseEther("0.001");
const REWARD = ethers.parseEther("0.001");
const PAYOUT = ethers.parseEther("0.002");
const STATUS_ACTIVE = 2;
const STATUS_FINISHED = 3;
const STATUS_ABANDONED = 4;
const PHASE_PLAYER_TURN = 0;
const PHASE_PLAYER_RESOLVING = 1;
const PHASE_BOT_TURN = 2;
const PHASE_BOT_RESOLVING = 3;

async function deployFixture() {
  const factory = (await ethers.getContractFactory("ConfidentialBattleship")) as ConfidentialBattleship__factory;
  const contract = (await factory.deploy()) as ConfidentialBattleship;
  const address = await contract.getAddress();
  return { contract, address };
}

/** Public-decrypt a list of handles via the mock relayer and return the pieces
 *  the contract's checkSignatures() needs. */
async function publicDecrypt(handles: string[]) {
  const res = await fhevm.publicDecrypt(handles);
  return {
    handles,
    abiEncodedCleartexts: res.abiEncodedClearValues,
    decryptionProof: res.decryptionProof,
    clearValues: res.clearValues as Record<string, bigint | boolean>,
  };
}

/** Deploy both fleets for a game: ONE deployFleet tx per side, ZERO decrypts. */
async function deployBothFleets(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  await (await contract.connect(player).deployFleet(gameId, false)).wait();
  await (await contract.connect(player).deployFleet(gameId, true)).wait();
  const state = await contract.getPublicState(gameId);
  expect(Number(state.status)).to.eq(STATUS_ACTIVE);
  expect(Number(state.phase)).to.eq(PHASE_PLAYER_TURN);
}

/** Resolve the currently pending salvo (player or bot) generically. */
async function resolvePendingSalvo(contract: ConfidentialBattleship, gameId: bigint) {
  const handles = await contract.getPendingSalvoHandles(gameId);
  const dec = await publicDecrypt([...handles]);
  const state = await contract.getPublicState(gameId);
  if (Number(state.phase) === PHASE_PLAYER_RESOLVING) {
    const tx = await contract.resolveSalvo(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  } else {
    const tx = await contract.resolveBotSalvo(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  }
  const hits = handles.map((h) => dec.clearValues[h] as boolean);
  return { hits };
}

/** Run a lazy sunk check + resolve for one fleet. Returns the sunk mask after. */
async function sunkCheck(contract: ConfidentialBattleship, gameId: bigint, isBotFleet: boolean) {
  await (await contract.checkSunk(gameId, isBotFleet)).wait();
  const [, , handles] = await contract.getPendingSunkHandles(gameId);
  const dec = await publicDecrypt([...handles]);
  const tx = await contract.resolveSunk(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
  await tx.wait();
  const state = await contract.getPublicState(gameId);
  return Number(isBotFleet ? state.sunkBot : state.sunkPlayer);
}

/** Play only the bot's move for the current round (phase must be BOT_TURN,
 *  or BOT_RESOLVING on the merged targeted path where resolveSalvo already
 *  fired the bot — see _fireBotSalvo).
 *  Returns { target, targeted, merged } where target is the first fired
 *  cell and merged is true when the bot's fire rode inside resolveSalvo. */
async function playBotMove(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  const phaseNow = await contract.getPublicState(gameId);
  if (Number(phaseNow.phase) === PHASE_BOT_RESOLVING) {
    // Merged targeted path: the bot already fired inside resolveSalvo.
    // Its targets stay readable via getBotTargetHandles (botTargetReady
    // is left set until resolveBotSalvo) — read them, then resolve.
    const [targeted, targets] = await contract.getBotTargetHandles(gameId);
    expect(targeted).to.eq(true, "merged bot fire must be targeted mode");
    await resolvePendingSalvo(contract, gameId);
    return { target: Number(targets[0]), targeted: true, merged: true };
  }
  const [targeted, targets, huntHandles] = await contract.getBotTargetHandles(gameId);
  let fireTx;
  let firstTarget: number;
  if (targeted) {
    const t = [...targets].map(Number);
    firstTarget = t[0];
    // Targeted mode needs NO decryption proof: targets are plaintext.
    fireTx = await contract.botFireSalvo(gameId, t, [], "0x", "0x");
    await fireTx.wait();
  } else {
    const dec = await publicDecrypt([...huntHandles]);
    const draws = huntHandles.map((h) => Number(dec.clearValues[h] as bigint));
    const s = await contract.getPublicState(gameId);
    const picked: number[] = [];
    for (const d of draws) {
      if ((s.botFiredMask & (1n << BigInt(d))) === 0n && !picked.includes(d)) picked.push(d);
    }
    if (picked.length < 3) {
      // All draws fired/duplicates: redraw and retry.
      await (await contract.connect(player).botPickTargets(gameId)).wait();
      return playBotMove(contract, gameId, player);
    }
    firstTarget = picked[0];
    fireTx = await contract.botFireSalvo(gameId, picked, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await fireTx.wait();
  }
  await resolvePendingSalvo(contract, gameId);
  return { target: firstTarget, targeted, merged: false };
}

/** Smart player targeting from PUBLIC state only: unfired neighbours of hit
 *  cells first (cell order), then a parity scan — even-parity cells first
 *  (every len-2+ ship covers an even cell, so all ships are found after at
 *  most 18 scan shots), then odd-parity cells. */
function smartTargets(firedMask: bigint, hitMask: bigint): number[] {
  const targets: number[] = [];
  const isFired = (c: number) => (firedMask & (1n << BigInt(c))) !== 0n;
  for (let cell = 0; cell < 36; cell++) {
    if ((hitMask & (1n << BigInt(cell))) === 0n) continue;
    const row = Math.floor(cell / 6);
    const col = cell % 6;
    const nb: number[] = [];
    if (row > 0) nb.push(cell - 6);
    if (row < 5) nb.push(cell + 6);
    if (col > 0) nb.push(cell - 1);
    if (col < 5) nb.push(cell + 1);
    for (const n of nb) {
      if (!isFired(n) && !targets.includes(n)) targets.push(n);
    }
    if (targets.length >= 3) break;
  }
  // Parity scan: even (r+c) cells first, then odd — finds every ship fast.
  for (let parity = 0; parity < 2 && targets.length < 3; parity++) {
    for (let cell = 0; cell < 36 && targets.length < 3; cell++) {
      const row = Math.floor(cell / 6);
      const col = cell % 6;
      if ((row + col) % 2 !== parity) continue;
      if (!isFired(cell) && !targets.includes(cell)) targets.push(cell);
    }
  }
  return targets.slice(0, 3);
}

/** Play one full round with smart player targeting. Returns player hit bits. */
async function playSmartRound(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  const before = await contract.getPublicState(gameId);
  const cells = smartTargets(before.playerFiredMask, before.playerHitMask);
  const fireTx = await contract.connect(player).fireSalvo(gameId, cells);
  await fireTx.wait();
  const { hits } = await resolvePendingSalvo(contract, gameId);
  const state = await contract.getPublicState(gameId);
  if (Number(state.status) === STATUS_FINISHED) return { hits, botMove: null };
  const botMove = await playBotMove(contract, gameId, player);
  return { hits, botMove };
}

/** Play a whole game with smart targeting until it finishes. Returns the
 *  final state plus per-round hit counts. */
async function playFullSmartGame(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  let rounds = 0;
  let playerSalvoHits = 0;
  while (true) {
    const state = await contract.getPublicState(gameId);
    if (Number(state.status) === STATUS_FINISHED) break;
    const { hits } = await playSmartRound(contract, gameId, player);
    playerSalvoHits += hits.filter(Boolean).length;
    rounds++;
    if (rounds > 20) throw new Error("game did not finish within 20 rounds");
  }
  const finalState = await contract.getPublicState(gameId);
  return { finalState, rounds, playerSalvoHits };
}

/** User-decrypt the player's own board (7 cells). */
async function decryptOwnBoard(
  contract: ConfidentialBattleship,
  address: string,
  gameId: bigint,
  player: HardhatEthersSigner,
) {
  const handles = await contract.connect(player).getOwnCells(gameId);
  expect(handles.length).to.eq(7);
  const cells: number[] = [];
  for (const h of handles) {
    const v = await fhevm.userDecryptEuint(FhevmType.euint8, h, address, player);
    cells.push(Number(v));
  }
  return cells;
}

/** Assert a decrypted fleet is valid by construction: straight, contiguous,
 *  in-bounds, correct zones, no overlaps. */
function assertValidFleet(cells: number[]) {
  expect(cells.every((c) => c >= 0 && c < 36)).to.eq(true);
  expect(new Set(cells).size).to.eq(7);
  for (let s = 0; s < 3; s++) {
    const seg = cells.slice(SHIP_STARTS[s], SHIP_STARTS[s] + SHIP_LENGTHS[s]).sort((a, b) => a - b);
    const step = seg[1] - seg[0];
    expect(step === 1 || step === 6).to.eq(true, `ship ${s} step ${step}`);
    for (let k = 1; k < seg.length; k++) {
      expect(seg[k] - seg[k - 1]).to.eq(step);
    }
    // Horizontal ships stay in one row; vertical ships stay in one column.
    if (step === 1) expect(Math.floor(seg[0] / 6)).to.eq(Math.floor(seg[seg.length - 1] / 6));
    if (step === 6) expect(seg[0] % 6).to.eq(seg[seg.length - 1] % 6);
    // Zone: ship s lives in rows [2s, 2s+1].
    const [r0, r1] = SHIP_ZONE_ROWS[s];
    for (const c of seg) {
      const row = Math.floor(c / 6);
      expect(row >= r0 && row <= r1).to.eq(true, `ship ${s} cell ${c} outside zone rows ${r0}-${r1}`);
    }
    // Ship0 (len 3) cannot fit vertically in a 2-row zone: must be horizontal.
    if (s === 0) expect(step).to.eq(1);
  }
}

describe("ConfidentialBattleship v4", function () {
  let signers: Signers;
  let contract: ConfidentialBattleship;
  let address: string;

  before(async function () {
    const ethSigners = await ethers.getSigners();
    signers = { deployer: ethSigners[0], player: ethSigners[1], stranger: ethSigners[2] };
  });

  beforeEach(async function () {
    if (!fhevm.isMock) {
      console.warn("This suite cannot run on Sepolia Testnet");
      this.skip();
    }
    ({ contract, address } = await deployFixture());
  });

  it("creates a game in PLACING status", async function () {
    const tx = await contract.connect(signers.player).createGame();
    await tx.wait();
    const state = await contract.getPublicState(1);
    expect(state.status).to.eq(STATUS_PLACING);
    expect(state.player).to.eq(signers.player.address);
  });

  it("deploys both fleets in 1 tx each with zero decrypts -> ACTIVE", async function () {
    await contract.connect(signers.player).createGame();
    // No publicDecrypt call anywhere in this test: placement needs none.
    await (await contract.connect(signers.player).deployFleet(1, false)).wait();
    const mid = await contract.getPublicState(1);
    expect(Number(mid.status)).to.eq(STATUS_PLACING); // bot fleet still missing
    await expect(contract.connect(signers.player).deployFleet(1, false)).to.be.revertedWithCustomError(
      contract,
      "FleetAlreadyDeployed",
    );
    await (await contract.connect(signers.player).deployFleet(1, true)).wait();
    const state = await contract.getPublicState(1);
    expect(Number(state.status)).to.eq(STATUS_ACTIVE);
    expect(Number(state.phase)).to.eq(PHASE_PLAYER_TURN);
  });

  it("createGameAndDeploy: ONE tx creates a game with both fleets -> ACTIVE", async function () {
    // No publicDecrypt call anywhere in this test: setup needs none.
    const tx = await contract.connect(signers.player).createGameAndDeploy({ value: STAKE });
    await expect(tx)
      .to.emit(contract, "GameCreated")
      .withArgs(1, signers.player.address);
    await expect(tx).to.emit(contract, "FleetsDeployed").withArgs(1);
    await expect(tx)
      .to.emit(contract, "StakePlaced")
      .withArgs(1, signers.player.address, STAKE);
    const state = await contract.getPublicState(1);
    expect(Number(state.status)).to.eq(STATUS_ACTIVE);
    expect(Number(state.phase)).to.eq(PHASE_PLAYER_TURN);
    expect(state.player).to.eq(signers.player.address);
    // Both fleets are committed: the game is ACTIVE, so any further
    // deployFleet reverts with NotPlacing (checked before the committed
    // flag). ACTIVE itself is the proof both fleets committed — the
    // status only flips once player AND bot fleets are in.
    await expect(contract.connect(signers.player).deployFleet(1, false)).to.be.revertedWithCustomError(
      contract,
      "NotPlacing",
    );
    await expect(contract.connect(signers.player).deployFleet(1, true)).to.be.revertedWithCustomError(
      contract,
      "NotPlacing",
    );
    // The next game still gets the next id.
    await (await contract.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
    const state2 = await contract.getPublicState(2);
    expect(Number(state2.status)).to.eq(STATUS_ACTIVE);
    expect(Number(await contract.nextGameId())).to.eq(3);
  });

  it("salvo plays from a game created via createGameAndDeploy", async function () {
    await (await contract.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
    const cells = [0, 7, 20];
    await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
    const state0 = await contract.getPublicState(1);
    expect(Number(state0.phase)).to.eq(PHASE_PLAYER_RESOLVING);
    const { hits } = await resolvePendingSalvo(contract, 1n);
    expect(hits.length).to.eq(3);
    const state = await contract.getPublicState(1);
    expect(Number(state.phase)).to.eq(PHASE_BOT_TURN);
    let expectedFired = 0n;
    let expectedHit = 0n;
    cells.forEach((c, j) => {
      expectedFired |= 1n << BigInt(c);
      if (hits[j]) expectedHit |= 1n << BigInt(c);
    });
    expect(state.playerFiredMask).to.eq(expectedFired);
    expect(state.playerHitMask).to.eq(expectedHit);
    expect(Number(state.playerHits)).to.eq(hits.filter(Boolean).length);
  });

  it("fleet validity by construction over several random fleets", async function () {
    this.timeout(300000);
    for (let g = 1; g <= 5; g++) {
      await contract.connect(signers.player).createGame();
      await deployBothFleets(contract, BigInt(g), signers.player);
      const cells = await decryptOwnBoard(contract, address, BigInt(g), signers.player);
      assertValidFleet(cells);
    }
  });

  it("a stranger cannot read the player's board handles", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    await expect(contract.connect(signers.stranger).getOwnCells(1)).to.be.revertedWithCustomError(
      contract,
      "NotPlayer",
    );
  });

  it("salvo: fire 3 cells, resolve 3 hit bits, masks/hits update correctly", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    const cells = [0, 7, 20];
    await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
    const state0 = await contract.getPublicState(1);
    expect(Number(state0.phase)).to.eq(PHASE_PLAYER_RESOLVING);
    const { hits } = await resolvePendingSalvo(contract, 1n);
    expect(hits.length).to.eq(3);
    const state = await contract.getPublicState(1);
    expect(Number(state.phase)).to.eq(PHASE_BOT_TURN);
    // Fired mask has exactly the 3 shot cells; hit mask matches the hit bits.
    let expectedFired = 0n;
    let expectedHit = 0n;
    cells.forEach((c, j) => {
      expectedFired |= 1n << BigInt(c);
      if (hits[j]) expectedHit |= 1n << BigInt(c);
    });
    expect(state.playerFiredMask).to.eq(expectedFired);
    expect(state.playerHitMask).to.eq(expectedHit);
    expect(Number(state.playerHits)).to.eq(hits.filter(Boolean).length);
  });

  it("duplicate / out-of-bounds / out-of-turn salvos revert", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    await expect(contract.connect(signers.player).fireSalvo(1, [0, 0, 1])).to.be.revertedWithCustomError(
      contract,
      "DuplicateCell",
    );
    await expect(contract.connect(signers.player).fireSalvo(1, [0, 1, 36])).to.be.revertedWithCustomError(
      contract,
      "InvalidCell",
    );
    await expect(contract.connect(signers.stranger).fireSalvo(1, [0, 1, 2])).to.be.revertedWithCustomError(
      contract,
      "NotPlayer",
    );
    await (await contract.connect(signers.player).fireSalvo(1, [0, 1, 2])).wait();
    // Second salvo while the first is still resolving must revert (wrong phase).
    await expect(contract.connect(signers.player).fireSalvo(1, [3, 4, 5])).to.be.revertedWithCustomError(
      contract,
      "WrongPhase",
    );
    // checkSunk is also blocked while a salvo is resolving.
    await expect(contract.checkSunk(1, true)).to.be.revertedWithCustomError(contract, "SunkCheckNotAllowed");
    await resolvePendingSalvo(contract, 1n);
    // Bot's turn now: a player salvo reverts; let the bot move, then the
    // player can shoot again — but not at an already-fired cell.
    await expect(contract.connect(signers.player).fireSalvo(1, [3, 4, 5])).to.be.revertedWithCustomError(
      contract,
      "WrongPhase",
    );
    await playBotMove(contract, 1n, signers.player);
    await expect(contract.connect(signers.player).fireSalvo(1, [0, 3, 4])).to.be.revertedWithCustomError(
      contract,
      "CellAlreadyFired",
    );
  });

  it("bot salvo end-to-end over several rounds (targets unfired, hits update)", async function () {
    this.timeout(300000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    for (let round = 0; round < 5; round++) {
      const before = await contract.getPublicState(1);
      const { hits, botMove } = await playSmartRound(contract, 1n, signers.player);
      void hits;
      expect(botMove).to.not.eq(null);
      const after = await contract.getPublicState(1);
      expect(Number(after.status)).to.eq(STATUS_ACTIVE);
      expect(Number(after.phase)).to.eq(PHASE_PLAYER_TURN);
      // Bot fired 3 new cells: fired mask grew by exactly 3 bits.
      const popcount = (m: bigint) => m.toString(2).replace(/0/g, "").length;
      expect(popcount(after.botFiredMask) - popcount(before.botFiredMask)).to.eq(3);
      expect(Number(after.botHits)).to.eq(popcount(after.botHitMask));
      expect(Number(after.playerHits)).to.eq(popcount(after.playerHitMask));
      // Bot targets were unfired before the bot move (checked inside the
      // contract too — CellAlreadyFired would have reverted otherwise).
      expect((after.botFiredMask & before.botFiredMask) === before.botFiredMask).to.eq(true);
    }
  });

  it("bot targeted mode: after a bot hit, next targets are plaintext neighbours", async function () {
    this.timeout(600000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    // Play rounds until the bot scores a hit (or the game ends). The bot
    // preview is only readable between the player's resolve and the bot move
    // (phase BOT_TURN), so each round is inlined here instead of playSmartRound.
    let sawTargeted = false;
    for (let round = 0; round < 12; round++) {
      const state = await contract.getPublicState(1);
      if (Number(state.status) === STATUS_FINISHED) break;
      const cells = smartTargets(state.playerFiredMask, state.playerHitMask);
      await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
      await resolvePendingSalvo(contract, 1n);
      const after = await contract.getPublicState(1);
      if (Number(after.status) === STATUS_FINISHED) break;
      if (Number(after.botHits) === 0) {
        await playBotMove(contract, 1n, signers.player);
        continue;
      }
      // There is now at least one unresolved bot hit: read the next preview.
      const [targeted, targets] = await contract.getBotTargetHandles(1);
      // Unfired neighbours of bot hit cells, in cell order.
      const neighbours: number[] = [];
      const seen = new Set<number>();
      for (let cell = 0; cell < 36; cell++) {
        if ((after.botHitMask & (1n << BigInt(cell))) === 0n) continue;
        const row = Math.floor(cell / 6);
        const col = cell % 6;
        const nb: number[] = [];
        if (row > 0) nb.push(cell - 6);
        if (row < 5) nb.push(cell + 6);
        if (col > 0) nb.push(cell - 1);
        if (col < 5) nb.push(cell + 1);
        for (const n of nb) {
          if ((after.botFiredMask & (1n << BigInt(n))) === 0n && !seen.has(n)) {
            seen.add(n);
            neighbours.push(n);
          }
        }
      }
      if (neighbours.length > 0) {
        expect(targeted).to.eq(true);
        const t = [...targets].map(Number);
        // First min(3, neighbours) targets are exactly those neighbours.
        const n = Math.min(3, neighbours.length);
        expect(t.slice(0, n)).to.deep.eq(neighbours.slice(0, n));
        // All 3 targets unfired.
        for (const c of t) expect((after.botFiredMask & (1n << BigInt(c))) === 0n).to.eq(true);
        sawTargeted = true;
        break;
      }
      await playBotMove(contract, 1n, signers.player);
    }
    expect(sawTargeted).to.eq(true, "bot never entered targeted mode in 12 rounds");
  });

  it("merged targeted round: resolveSalvo fires the bot in the same tx", async function () {
    this.timeout(600000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    // Play rounds until the bot has a hit with unfired neighbours: the next
    // resolve must then fire the bot in the SAME tx (phase BOT_RESOLVING,
    // bot salvo pending, targets readable) — no botFireSalvo call.
    let sawMerged = false;
    for (let round = 0; round < 12; round++) {
      const state = await contract.getPublicState(1);
      if (Number(state.status) === STATUS_FINISHED) break;
      const cells = smartTargets(state.playerFiredMask, state.playerHitMask);
      await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
      const beforeBotFired = await contract.getPublicState(1);
      await resolvePendingSalvo(contract, 1n);
      const after = await contract.getPublicState(1);
      if (Number(after.status) === STATUS_FINISHED) break;
      const [targeted, targets] = await contract.getBotTargetHandles(1);
      if (!targeted) {
        // Hunt round: the bot has not fired yet — finish it the old way.
        await playBotMove(contract, 1n, signers.player);
        continue;
      }
      // Targeted: the bot must already have fired inside resolveSalvo.
      expect(Number(after.phase)).to.eq(PHASE_BOT_RESOLVING, "targeted resolve must merge the bot fire");
      // The bot's salvo is pending: its hit handles are readable...
      const handles = await contract.getPendingSalvoHandles(1);
      expect(handles.length).to.eq(3);
      // ...and its targets are the deterministic neighbours from public state.
      const neighbours: number[] = [];
      const seen = new Set<number>();
      for (let cell = 0; cell < 36; cell++) {
        if ((after.botHitMask & (1n << BigInt(cell))) === 0n) continue;
        const row = Math.floor(cell / 6);
        const col = cell % 6;
        const nb: number[] = [];
        if (row > 0) nb.push(cell - 6);
        if (row < 5) nb.push(cell + 6);
        if (col > 0) nb.push(cell - 1);
        if (col < 5) nb.push(cell + 1);
        for (const n of nb) {
          if ((after.botFiredMask & (1n << BigInt(n))) === 0n && !seen.has(n)) {
            seen.add(n);
            neighbours.push(n);
          }
        }
      }
      const t = [...targets].map(Number);
      const n = Math.min(3, neighbours.length);
      expect(t.slice(0, n)).to.deep.eq(neighbours.slice(0, n));
      // A separate botFireSalvo must now revert: the bot already fired.
      await expect(contract.botFireSalvo(1, t, [], "0x", "0x")).to.be.revertedWithCustomError(
        contract,
        "WrongPhase",
      );
      // Resolve the bot's salvo; the game returns to the player's turn and
      // the bot fired exactly 3 new cells.
      await resolvePendingSalvo(contract, 1n);
      const done = await contract.getPublicState(1);
      expect(Number(done.phase)).to.eq(PHASE_PLAYER_TURN);
      const popcount = (m: bigint) => m.toString(2).replace(/0/g, "").length;
      expect(popcount(done.botFiredMask) - popcount(beforeBotFired.botFiredMask)).to.eq(3);
      sawMerged = true;
      break;
    }
    expect(sawMerged).to.eq(true, "no targeted (merged) round in 12 rounds");
  });

  it("hunt round still goes through BOT_TURN and botFireSalvo", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    // Round 1: the bot has no hits yet, so it must be hunt mode.
    const cells = smartTargets(0n, 0n);
    await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
    await resolvePendingSalvo(contract, 1n);
    const state = await contract.getPublicState(1);
    expect(Number(state.status)).to.eq(STATUS_ACTIVE);
    expect(Number(state.phase)).to.eq(PHASE_BOT_TURN, "hunt round must stop at BOT_TURN");
    const [targeted] = await contract.getBotTargetHandles(1);
    expect(targeted).to.eq(false);
    // The old path still works: botFireSalvo + resolve.
    const botMove = await playBotMove(contract, 1n, signers.player);
    expect(botMove.merged).to.eq(false);
    expect(botMove.targeted).to.eq(false);
    const done = await contract.getPublicState(1);
    expect(Number(done.phase)).to.eq(PHASE_PLAYER_TURN);
  });

  it("full game completes with merged targeted rounds", async function () {
    this.timeout(1200000);
    // A game can in principle end before the bot ever scores a hit, so
    // allow a second game — two straight games with no merged round is
    // negligible, and each game must still finish cleanly.
    let mergedRounds = 0;
    for (let g = 1; g <= 2 && mergedRounds === 0; g++) {
      await contract.connect(signers.player).createGame();
      await deployBothFleets(contract, BigInt(g), signers.player);
      let rounds = 0;
      while (true) {
        const state = await contract.getPublicState(g);
        if (Number(state.status) === STATUS_FINISHED) break;
        const { botMove } = await playSmartRound(contract, BigInt(g), signers.player);
        rounds++;
        if (botMove && botMove.merged) mergedRounds++;
        if (rounds > 20) throw new Error("game did not finish within 20 rounds");
      }
      const finalState = await contract.getPublicState(g);
      expect(Number(finalState.status)).to.eq(STATUS_FINISHED);
      console.log(`        game ${g}: ${rounds} rounds, merged rounds so far: ${mergedRounds}`);
    }
    expect(mergedRounds).to.be.gte(1, "no merged targeted round in 2 full games");
  });

  it("lazy sunk: sunk mask stays 0 until checkSunk+resolveSunk, then sets + emits", async function () {
    this.timeout(900000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    const gameId = 1n;
    let rounds = 0;
    while (true) {
      const before = await contract.getPublicState(gameId);
      if (Number(before.status) === STATUS_FINISHED) break;
      const prevSunkBot = Number(before.sunkBot);
      await playSmartRound(contract, gameId, signers.player);
      rounds++;
      const mid = await contract.getPublicState(gameId);
      // LAZINESS: the salvo did not touch the sunk mask by itself.
      expect(Number(mid.sunkBot)).to.eq(prevSunkBot);
      if (Number(mid.status) === STATUS_FINISHED) break;
      // Now explicitly check + resolve: mask may advance, never regress.
      const sunkAfter = await sunkCheck(contract, gameId, true);
      expect(sunkAfter).to.be.gte(prevSunkBot);
      if (rounds > 20) throw new Error("game did not finish within 20 rounds");
    }
    const finalState = await contract.getPublicState(gameId);
    expect(Number(finalState.status)).to.eq(STATUS_FINISHED);
    // Final sunk check on the LOSER's fleet (the one that took 7 hits):
    // all 3 of its ships sank. Either side may have won.
    const playerWon = !finalState.winnerIsBot;
    if (playerWon) expect(Number(finalState.playerHits)).to.eq(7);
    else expect(Number(finalState.botHits)).to.eq(7);
    const sunkFinal = await sunkCheck(contract, gameId, playerWon);
    expect(sunkFinal).to.eq(7);
    // ShipSunk was emitted once per ship of the loser's fleet.
    const events = await contract.queryFilter(contract.filters.ShipSunk(gameId));
    const loserSunkEvents = events.filter(
      (e) => (e.args as unknown as { isBotFleet: boolean }).isBotFleet === playerWon,
    );
    expect(loserSunkEvents.length).to.eq(3);
    // A second checkSunk+resolveSunk emits nothing new (already sunk).
    await sunkCheck(contract, gameId, playerWon);
    const events2 = await contract.queryFilter(contract.filters.ShipSunk(gameId));
    expect(events2.length).to.eq(events.length);
  });

  it("win at 7 hits + reveal afterwards", async function () {
    this.timeout(1200000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    // Reveal is blocked mid-game.
    await expect(contract.revealBoards(1)).to.be.revertedWithCustomError(contract, "GameNotFinished");
    // Play one full game with smart targeting. Either side may win — the win
    // condition (exactly 7 hits) and the reveal are asserted for whoever wins.
    const { finalState } = await playFullSmartGame(contract, 1n, signers.player);
    const gameId = 1n;
    expect(Number(finalState.status)).to.eq(STATUS_FINISHED);
    const playerWon = !finalState.winnerIsBot;
    if (playerWon) {
      expect(Number(finalState.playerHits)).to.eq(7);
      expect(Number(finalState.botHits)).to.be.lt(7);
    } else {
      expect(Number(finalState.botHits)).to.eq(7);
      expect(Number(finalState.playerHits)).to.be.lt(7);
    }

    // Final lazy sunk check on the loser's fleet: all 3 of its ships sank.
    const sunkFinal = await sunkCheck(contract, gameId, playerWon);
    expect(sunkFinal).to.eq(7);

    // Reveal: request, decrypt the 14 handles, confirm, then verify.
    const ownCells = await decryptOwnBoard(contract, address, gameId, signers.player);
    const revealTx = await contract.revealBoards(gameId);
    const revealReceipt = await revealTx.wait();
    console.log(
      `        revealBoards: gas=${revealReceipt!.gasUsed} HCU=${fhevm.computeTransactionHCU(revealReceipt!).globalHCU}`,
    );
    await expect(contract.revealBoards(gameId)).to.be.revertedWithCustomError(contract, "AlreadyRevealed");
    const revealHandles = await contract.getRevealHandles(gameId);
    const dec = await publicDecrypt([...revealHandles]);
    const confirmTx = await contract.confirmReveal(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    const confirmReceipt = await confirmTx.wait();
    console.log(
      `        confirmReveal: gas=${confirmReceipt!.gasUsed} HCU=${fhevm.computeTransactionHCU(confirmReceipt!).globalHCU}`,
    );
    const [revealedPlayer, revealedBot] = await contract.getRevealedCells(gameId);
    expect([...revealedPlayer].map(Number).sort((a, b) => a - b)).to.deep.eq([...ownCells].sort((a, b) => a - b));
    const botCells = [...revealedBot].map(Number);
    expect(new Set(botCells).size).to.eq(7);
    expect(botCells.every((c) => c >= 0 && c < 36)).to.eq(true);
    assertValidFleet(botCells);
    // Every cell the player hit must be one of the bot's revealed cells.
    const refreshedState = await contract.getPublicState(gameId);
    for (let cell = 0; cell < 36; cell++) {
      if ((refreshedState.playerHitMask & (1n << BigInt(cell))) !== 0n) {
        expect(botCells).to.include(cell);
      }
    }
  });

  it("abandonGame: player any time, stranger only after 24h", async function () {
    await contract.connect(signers.player).createGame();
    await expect(contract.connect(signers.stranger).abandonGame(1)).to.be.revertedWithCustomError(
      contract,
      "NotPlayer",
    );
    await (await contract.connect(signers.player).abandonGame(1)).wait();
    const state = await contract.getPublicState(1);
    expect(state.status).to.eq(STATUS_ABANDONED);
    await expect(contract.connect(signers.player).abandonGame(1)).to.be.revertedWithCustomError(
      contract,
      "NotActive",
    );
    // Stale game: anyone may abandon after 24h.
    await contract.connect(signers.player).createGame();
    await time.increase(25 * 3600);
    await (await contract.connect(signers.stranger).abandonGame(2)).wait();
    const state2 = await contract.getPublicState(2);
    expect(state2.status).to.eq(STATUS_ABANDONED);
  });

  it("measures gas + HCU per function (recorded in docs/GAS.md)", async function () {
    this.timeout(600000);
    const measure = async (label: string, tx: Promise<import("ethers").ContractTransactionResponse>) => {
      const receipt = await (await tx).wait();
      const hcu = fhevm.computeTransactionHCU(receipt!);
      console.log(`        ${label}: gas=${receipt!.gasUsed} HCU=${hcu.globalHCU} (maxDepth=${hcu.maxHCUDepth})`);
      return receipt!;
    };
    await measure("createGame", contract.connect(signers.player).createGame());
    await measure("deployFleet(player)", contract.connect(signers.player).deployFleet(1, false));
    await measure("deployFleet(bot)", contract.connect(signers.player).deployFleet(1, true));
    const s1 = await contract.getPublicState(1);
    expect(Number(s1.status)).to.eq(STATUS_ACTIVE);

    const t0 = Date.now();
    await measure("fireSalvo", contract.connect(signers.player).fireSalvo(1, [0, 1, 2]));
    await measure("resolveSalvo", (async () => {
      const handles = await contract.getPendingSalvoHandles(1);
      const dec = await publicDecrypt([...handles]);
      return contract.resolveSalvo(1, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    })());
    // checkSunk + resolveSunk on the bot fleet (may be all-false this early).
    await measure("checkSunk(bot)", contract.checkSunk(1, true));
    await measure("resolveSunk(bot)", (async () => {
      const [, , handles] = await contract.getPendingSunkHandles(1);
      const dec = await publicDecrypt([...handles]);
      return contract.resolveSunk(1, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    })());
    // Bot move: targeted (plaintext, no proof) or hunt (decrypt 3 draws,
    // pick 3 distinct unfired; redraw via botPickTargets if impossible).
    for (let attempt = 0; attempt < 4; attempt++) {
      const [targeted, targets, huntHandles] = await contract.getBotTargetHandles(1);
      if (targeted) {
        await measure("botFireSalvo(targeted)", contract.botFireSalvo(1, [...targets].map(Number), [], "0x", "0x"));
        break;
      }
      const dec = await publicDecrypt([...huntHandles]);
      const draws = huntHandles.map((h) => Number(dec.clearValues[h] as bigint));
      const st = await contract.getPublicState(1);
      const picked = draws.filter((d) => (st.botFiredMask & (1n << BigInt(d))) === 0n);
      const distinct = [...new Set(picked)];
      if (distinct.length === 3) {
        await measure(
          "botFireSalvo(hunt)",
          contract.botFireSalvo(1, distinct, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof),
        );
        break;
      }
      if (attempt === 3) throw new Error("could not pick 3 distinct unfired hunt targets in 4 attempts");
      await (await contract.connect(signers.player).botPickTargets(1)).wait();
    }
    await measure("resolveBotSalvo", (async () => {
      const handles = await contract.getPendingSalvoHandles(1);
      const dec = await publicDecrypt([...handles]);
      return contract.resolveBotSalvo(1, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    })());
    console.log(`        one full round (fire+resolve+botFire+resolveBot) wall-clock: ${Date.now() - t0}ms`);
    // Single-transaction setup (v3): create + both fleets in one call (v4: + 0.001 ETH stake).
    await measure(
      "createGameAndDeploy",
      contract.connect(signers.player).createGameAndDeploy({ value: STAKE }),
    );
    const s2 = await contract.getPublicState(2);
    expect(Number(s2.status)).to.eq(STATUS_ACTIVE);
  });

  it("times a full smart-targeting game (evidence for the ~2-3 min claim)", async function () {
    this.timeout(1200000);
    const tStart = Date.now();
    const log = (label: string, t: number) => console.log(`        [${((Date.now() - tStart) / 1000).toFixed(1)}s] ${label} (+${Date.now() - t}ms)`);
    let t = Date.now();
    await contract.connect(signers.player).createGame();
    log("createGame", t);

    t = Date.now();
    await (await contract.connect(signers.player).deployFleet(1, false)).wait();
    log("deployFleet(player) — whole fleet, 0 decrypts", t);
    t = Date.now();
    await (await contract.connect(signers.player).deployFleet(1, true)).wait();
    log("deployFleet(bot) — whole fleet, 0 decrypts", t);

    let rounds = 0;
    let salvoMs = 0;
    let botMs = 0;
    while (true) {
      const state = await contract.getPublicState(1);
      if (Number(state.status) === STATUS_FINISHED) break;
      rounds++;
      t = Date.now();
      const before = await contract.getPublicState(1);
      const cells = smartTargets(before.playerFiredMask, before.playerHitMask);
      await (await contract.connect(signers.player).fireSalvo(1, cells)).wait();
      await resolvePendingSalvo(contract, 1n);
      const dSalvo = Date.now() - t;
      salvoMs += dSalvo;
      const mid = await contract.getPublicState(1);
      if (Number(mid.status) === STATUS_FINISHED) {
        log(`round ${rounds}: player salvo (WIN)`, t);
        break;
      }
      t = Date.now();
      await playBotMove(contract, 1n, signers.player);
      const dBot = Date.now() - t;
      botMs += dBot;
      log(`round ${rounds}: player salvo +${dSalvo}ms, bot move +${dBot}ms`, t);
    }
    const finalState = await contract.getPublicState(1);
    const totalMs = Date.now() - tStart;
    console.log(`        FULL GAME: rounds=${rounds} winner=${finalState.winnerIsBot ? "bot" : "player"} playerHits=${finalState.playerHits} botHits=${finalState.botHits}`);
    console.log(`        FULL GAME: player-salvo total=${salvoMs}ms (avg ${Math.round(salvoMs / rounds)}ms/round), bot total=${botMs}ms (avg ${Math.round(botMs / Math.max(1, rounds - (finalState.winnerIsBot ? 0 : 1)))}ms/round)`);
    console.log(`        FULL GAME: wall-clock total=${(totalMs / 1000).toFixed(1)}s`);
    expect(Number(finalState.status)).to.eq(STATUS_FINISHED);
    expect(Number(finalState.playerHits) === 7 || Number(finalState.botHits) === 7).to.eq(true);
  });

  // ------------------------------------------------------------------------
  // v4 STAKE
  // ------------------------------------------------------------------------
  it("v4 stake: setup escrows 0.001 ETH; wrong value reverts", async function () {
    await expect(contract.connect(signers.player).createGameAndDeploy()).to.be.revertedWithCustomError(
      contract,
      "IncorrectStake",
    );
    await expect(
      contract.connect(signers.player).createGameAndDeploy({ value: ethers.parseEther("0.0005") }),
    ).to.be.revertedWithCustomError(contract, "IncorrectStake");
    await expect(
      contract.connect(signers.player).createGameAndDeploy({ value: ethers.parseEther("0.002") }),
    ).to.be.revertedWithCustomError(contract, "IncorrectStake");
    const balBefore = await ethers.provider.getBalance(address);
    const tx = await contract.connect(signers.player).createGameAndDeploy({ value: STAKE });
    await expect(tx).to.emit(contract, "StakePlaced").withArgs(1, signers.player.address, STAKE);
    await tx.wait();
    const balAfter = await ethers.provider.getBalance(address);
    expect(balAfter - balBefore).to.eq(STAKE);
    const [placed, settled] = await contract.getStakeState(1);
    expect(placed).to.eq(true);
    expect(settled).to.eq(false);
    // Legacy createGame path carries no stake.
    await (await contract.connect(signers.player).createGame()).wait();
    const [placed2, settled2] = await contract.getStakeState(2);
    expect(placed2).to.eq(false);
    expect(settled2).to.eq(false);
  });

  it("v4 stake: fundPool is deployer-only and tracks the pool", async function () {
    await expect(
      contract.connect(signers.stranger).fundPool({ value: ethers.parseEther("0.01") }),
    ).to.be.revertedWithCustomError(contract, "NotOwner");
    await expect(contract.connect(signers.deployer).fundPool({ value: 0 })).to.be.revertedWithCustomError(
      contract,
      "ZeroAmount",
    );
    const tx = await contract.connect(signers.deployer).fundPool({ value: ethers.parseEther("0.02") });
    await expect(tx)
      .to.emit(contract, "PoolFunded")
      .withArgs(signers.deployer.address, ethers.parseEther("0.02"), ethers.parseEther("0.02"));
    await tx.wait();
    expect(await contract.housePool()).to.eq(ethers.parseEther("0.02"));
    await (await contract.connect(signers.deployer).fundPool({ value: ethers.parseEther("0.01") })).wait();
    expect(await contract.housePool()).to.eq(ethers.parseEther("0.03"));
  });

  it("v4 stake: player win pays 0.002 ETH (stake + 0.001 reward)", async function () {
    this.timeout(1200000);
    await (await contract.connect(signers.deployer).fundPool({ value: ethers.parseEther("0.02") })).wait();
    let sawPlayerWin = false;
    for (let g = 1; g <= 3 && !sawPlayerWin; g++) {
      const gameId = BigInt(g);
      const poolBefore = await contract.housePool();
      const balBefore = await ethers.provider.getBalance(address);
      await (await contract.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
      const { finalState } = await playFullSmartGame(contract, gameId, signers.player);
      if (finalState.winnerIsBot) continue; // forfeit path; covered by the bot-win test
      sawPlayerWin = true;
      const payouts = await contract.queryFilter(contract.filters.Payout(gameId));
      expect(payouts.length).to.eq(1, "exactly one Payout per game");
      expect(payouts[0].args.payout).to.eq(PAYOUT);
      expect(payouts[0].args.reward).to.eq(REWARD);
      expect(await contract.housePool()).to.eq(poolBefore - REWARD);
      // Balance: stake in (+0.001), payout out (-0.002) => net -0.001 vs before setup.
      const balAfter = await ethers.provider.getBalance(address);
      expect(balAfter).to.eq(balBefore - REWARD);
      const [placed, settled] = await contract.getStakeState(gameId);
      expect(placed).to.eq(true);
      expect(settled).to.eq(true);
    }
    expect(sawPlayerWin).to.eq(true, "no player win in 3 smart games");
  });

  it("v4 stake: bot win forfeits the stake to the pool", async function () {
    this.timeout(1200000);
    await (await contract.connect(signers.deployer).fundPool({ value: ethers.parseEther("0.02") })).wait();
    // Deliberately bad play: scan cells in order, no targeting, so the
    // bot's targeted mode usually outpaces the player. Loop until the
    // bot wins one game.
    let sawBotWin = false;
    for (let g = 1; g <= 4 && !sawBotWin; g++) {
      const gameId = BigInt(g);
      const poolBefore = await contract.housePool();
      const balBefore = await ethers.provider.getBalance(address);
      await (await contract.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
      let rounds = 0;
      while (true) {
        const state = await contract.getPublicState(gameId);
        if (Number(state.status) === STATUS_FINISHED) break;
        const fired = state.playerFiredMask;
        const cells: number[] = [];
        for (let c = 0; c < 36 && cells.length < 3; c++) {
          if ((fired & (1n << BigInt(c))) === 0n) cells.push(c);
        }
        await (await contract.connect(signers.player).fireSalvo(gameId, cells)).wait();
        await resolvePendingSalvo(contract, gameId);
        const mid = await contract.getPublicState(gameId);
        if (Number(mid.status) === STATUS_FINISHED) break;
        await playBotMove(contract, gameId, signers.player);
        if (++rounds > 20) throw new Error("game did not finish within 20 rounds");
      }
      const finalState = await contract.getPublicState(gameId);
      if (!finalState.winnerIsBot) continue;
      sawBotWin = true;
      const forfeits = await contract.queryFilter(contract.filters.StakeForfeited(gameId));
      expect(forfeits.length).to.eq(1, "exactly one StakeForfeited per game");
      expect(forfeits[0].args.amount).to.eq(STAKE);
      const payouts = await contract.queryFilter(contract.filters.Payout(gameId));
      expect(payouts.length).to.eq(0, "no Payout on a bot win");
      expect(await contract.housePool()).to.eq(poolBefore + STAKE);
      // Balance: stake in (+0.001), nothing out — the stake stays in the contract.
      const balAfter = await ethers.provider.getBalance(address);
      expect(balAfter).to.eq(balBefore + STAKE);
      const [placed, settled] = await contract.getStakeState(gameId);
      expect(placed).to.eq(true);
      expect(settled).to.eq(true);
    }
    expect(sawBotWin).to.eq(true, "no bot win in 4 bad-play games");
  });

  it("v4 stake: abandon forfeits the stake to the pool", async function () {
    await (await contract.connect(signers.deployer).fundPool({ value: ethers.parseEther("0.02") })).wait();
    const poolBefore = await contract.housePool();
    await (await contract.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
    const tx = await contract.connect(signers.player).abandonGame(1);
    await expect(tx).to.emit(contract, "StakeForfeited").withArgs(1, signers.player.address, STAKE);
    await tx.wait();
    expect(await contract.housePool()).to.eq(poolBefore + STAKE);
    const [placed, settled] = await contract.getStakeState(1);
    expect(placed).to.eq(true);
    expect(settled).to.eq(true);
    // No-stake game: abandon settles nothing.
    await contract.connect(signers.player).createGame();
    await (await contract.connect(signers.player).abandonGame(2)).wait();
    expect(await contract.housePool()).to.eq(poolBefore + STAKE);
    const [placed2, settled2] = await contract.getStakeState(2);
    expect(placed2).to.eq(false);
    expect(settled2).to.eq(false);
  });

  it("v4 stake: empty pool pays the stake back only (no reward)", async function () {
    this.timeout(1200000);
    // The pool starts empty. A bot win would forfeit the stake into it,
    // so each attempt uses a FRESH contract until the player wins the
    // first game — that is the only way the empty-pool case is exercised.
    let sawPlayerWin = false;
    for (let attempt = 1; attempt <= 3 && !sawPlayerWin; attempt++) {
      const fresh = await deployFixture();
      const c = fresh.contract;
      expect(await c.housePool()).to.eq(0);
      await (await c.connect(signers.player).createGameAndDeploy({ value: STAKE })).wait();
      const { finalState } = await playFullSmartGame(c, 1n, signers.player);
      if (finalState.winnerIsBot) continue;
      sawPlayerWin = true;
      const payouts = await c.queryFilter(c.filters.Payout(1));
      expect(payouts.length).to.eq(1);
      expect(payouts[0].args.payout).to.eq(STAKE);
      expect(payouts[0].args.reward).to.eq(0);
      expect(await c.housePool()).to.eq(0);
    }
    expect(sawPlayerWin).to.eq(true, "no player win in 3 fresh-contract attempts");
  });
});
