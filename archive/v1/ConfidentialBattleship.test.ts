import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { ethers, fhevm } from "hardhat";
import { ConfidentialBattleship, ConfidentialBattleship__factory } from "../types";
import { expect } from "chai";
import { FhevmType } from "@fhevm/hardhat-plugin";

type Signers = {
  deployer: HardhatEthersSigner;
  player: HardhatEthersSigner;
  stranger: HardhatEthersSigner;
};

// Ship lengths in fleet order.
const SHIP_LENGTHS = [5, 4, 3, 3, 2];
const SHIP_STARTS = [0, 5, 9, 12, 15];

const STATUS_PLACING = 1;
const STATUS_ACTIVE = 2;
const STATUS_FINISHED = 3;
const STATUS_ABANDONED = 4;
const PHASE_PLAYER_TURN = 0;
const PHASE_BOT_TURN = 2;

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

/** Deploy both fleets for a game, looping placement attempts until committed. */
async function deployBothFleets(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  for (const isBot of [false, true]) {
    await (await contract.connect(player).deployFleet(gameId, isBot)).wait();
    for (let attempt = 0; attempt < 35; attempt++) {
      const handle = await contract.getPendingValidHandle(gameId, isBot).catch(() => null);
      if (handle === null) break; // this side committed
      const dec = await publicDecrypt([handle]);
      const tx = await contract.resolvePlacement(gameId, isBot, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
      await tx.wait();
      const state = await contract.getPublicState(gameId);
      if (Number(state.status) === STATUS_ACTIVE) break;
    }
  }
  const state = await contract.getPublicState(gameId);
  expect(Number(state.status)).to.eq(STATUS_ACTIVE);
  expect(Number(state.phase)).to.eq(PHASE_PLAYER_TURN);
}

/** Resolve the currently pending shot (player or bot) generically. */
async function resolvePendingShot(contract: ConfidentialBattleship, gameId: bigint) {
  const handles = await contract.getPendingShotHandles(gameId);
  const dec = await publicDecrypt([...handles]);
  const state = await contract.getPublicState(gameId);
  if (Number(state.phase) === 1) {
    // PHASE_PLAYER_RESOLVING
    const tx = await contract.resolveShot(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  } else {
    const tx = await contract.resolveBotShot(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  }
  // clearValues are keyed by handle; hit is handles[0].
  return { hit: dec.clearValues[handles[0]] as boolean, dec };
}

/** Play only the bot's move for the current round (phase must be BOT_TURN). */
async function playBotMove(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner) {
  const [targeted, targetedHandle, huntHandles] = await contract.getBotTargetHandles(gameId);
  let target: number;
  if (targeted) {
    const dec = await publicDecrypt([targetedHandle]);
    target = Number(dec.clearValues[targetedHandle] as bigint);
    const tx = await contract.botFire(gameId, target, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  } else {
    const dec = await publicDecrypt([...huntHandles]);
    const targets = huntHandles.map((h) => Number(dec.clearValues[h] as bigint));
    let picked: number | null = null;
    for (const t of targets) {
      const s = await contract.getPublicState(gameId);
      if ((s.botFiredMask & (1n << BigInt(t))) === 0n) {
        picked = t;
        break;
      }
    }
    if (picked === null) {
      await (await contract.connect(player).botPickTarget(gameId)).wait();
      return playBotMove(contract, gameId, player);
    }
    target = picked;
    const tx = await contract.botFire(gameId, target, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
  }
  await resolvePendingShot(contract, gameId);
  return target;
}

/** Play one full round: player fires `cell`, bot fires via preview. Returns bot target. */
async function playRound(contract: ConfidentialBattleship, gameId: bigint, player: HardhatEthersSigner, cell: number) {
  const fireTx = await contract.connect(player).fire(gameId, cell);
  await fireTx.wait();
  const { hit } = await resolvePendingShot(contract, gameId);
  const state = await contract.getPublicState(gameId);
  if (Number(state.status) === STATUS_FINISHED) return { hit, botTarget: null as number | null };
  const botTarget = await playBotMove(contract, gameId, player);
  return { hit, botTarget };
}

describe("ConfidentialBattleship", function () {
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

  it("deploys valid fleets: placement resolves to ACTIVE", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
  });

  it("player can user-decrypt their own board, and it is a valid fleet", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    const handles = await contract.connect(signers.player).getOwnCells(1);
    expect(handles.length).to.eq(17);
    const cells: number[] = [];
    for (const h of handles) {
      const v = await fhevm.userDecryptEuint(FhevmType.euint8, h, address, signers.player);
      cells.push(Number(v));
    }
    // All cells in bounds, all distinct (no overlap).
    expect(cells.every((c) => c >= 0 && c < 100)).to.eq(true);
    expect(new Set(cells).size).to.eq(17);
    // Each ship is straight and contiguous: cells in each ship segment are
    // equally spaced by 1 (horizontal) or 10 (vertical).
    for (let s = 0; s < 5; s++) {
      const seg = cells.slice(SHIP_STARTS[s], SHIP_STARTS[s] + SHIP_LENGTHS[s]).sort((a, b) => a - b);
      const step = seg[1] - seg[0];
      expect(step === 1 || step === 10).to.eq(true);
      for (let k = 1; k < seg.length; k++) {
        expect(seg[k] - seg[k - 1]).to.eq(step);
      }
      // Horizontal ships stay in one row; vertical ships stay in one column.
      if (step === 1) expect(Math.floor(seg[0] / 10)).to.eq(Math.floor(seg[seg.length - 1] / 10));
      if (step === 10) expect(seg[0] % 10).to.eq(seg[seg.length - 1] % 10);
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

  it("revealBoards reverts mid-game (reveal guard)", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    await expect(contract.revealBoards(1)).to.be.revertedWithCustomError(contract, "GameNotFinished");
  });

  it("out-of-turn, duplicate and out-of-bounds shots revert", async function () {
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    await expect(contract.connect(signers.player).fire(1, 100)).to.be.revertedWithCustomError(contract, "InvalidCell");
    await expect(contract.connect(signers.stranger).fire(1, 0)).to.be.revertedWithCustomError(contract, "NotPlayer");
    await (await contract.connect(signers.player).fire(1, 0)).wait();
    // Second shot while the first is still resolving must revert (wrong phase).
    await expect(contract.connect(signers.player).fire(1, 1)).to.be.revertedWithCustomError(contract, "WrongPhase");
    await resolvePendingShot(contract, 1n);
    // Bot's turn now: let the bot move, then it is the player's turn again.
    await playBotMove(contract, 1n, signers.player);
    // Duplicate cell after resolution reverts.
    await expect(contract.connect(signers.player).fire(1, 0)).to.be.revertedWithCustomError(
      contract,
      "CellAlreadyFired",
    );
  });

  it("plays several full rounds end-to-end (player + bot)", async function () {
    this.timeout(300000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    let playerHits = 0;
    for (let cell = 0; cell < 10; cell++) {
      const { hit } = await playRound(contract, 1n, signers.player, cell);
      if (hit) playerHits++;
      const state = await contract.getPublicState(1);
      expect(Number(state.status)).to.eq(STATUS_ACTIVE);
      expect(Number(state.phase)).to.eq(PHASE_PLAYER_TURN);
      if (Number(state.status) === STATUS_FINISHED) break;
    }
    const state = await contract.getPublicState(1);
    expect(Number(state.playerHits)).to.eq(playerHits);
    expect(state.botHits).to.be.gte(0);
  });

  it("abandonGame works for the player, and blocks finished games", async function () {
    await contract.connect(signers.player).createGame();
    const tx = await contract.connect(signers.player).abandonGame(1);
    await tx.wait();
    const state = await contract.getPublicState(1);
    expect(state.status).to.eq(STATUS_ABANDONED);
    await expect(contract.connect(signers.player).abandonGame(1)).to.be.revertedWithCustomError(
      contract,
      "NotActive",
    );
  });

  it("measures gas + HCU per function (recorded in docs/GAS.md)", async function () {
    this.timeout(300000);
    const measure = async (label: string, tx: Promise<import("ethers").ContractTransactionResponse>) => {
      const receipt = await (await tx).wait();
      const hcu = fhevm.computeTransactionHCU(receipt!);
      console.log(`        ${label}: gas=${receipt!.gasUsed} HCU=${hcu.globalHCU} (maxDepth=${hcu.maxHCUDepth})`);
      return receipt!;
    };
    await measure("createGame", contract.connect(signers.player).createGame());
    // Placement HCU: measure one ship's deploy + resolve on game 1 (it stays in PLACING).
    await measure("deployFleet(player, ship 1)", contract.connect(signers.player).deployFleet(1, false));
    {
      const handle = await contract.getPendingValidHandle(1, false);
      const dec = await publicDecrypt([handle]);
      await measure(
        "resolvePlacement(player, ship 1)",
        contract.resolvePlacement(1, false, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof),
      );
    }
    // Finish placement on game 1, tracking the worst (last-ship) HCU.
    let maxPlacementHCU = 0;
    let maxPlacementGas = 0n;
    for (const isBot of [false, true]) {
      if (isBot) {
        await measure("deployFleet(bot, ship 1)", contract.connect(signers.player).deployFleet(1, true));
      }
      for (let attempt = 0; attempt < 35; attempt++) {
        const handle = await contract.getPendingValidHandle(1, isBot).catch(() => null);
        if (handle === null) break;
        const dec = await publicDecrypt([handle]);
        const receipt = await measure(
          `resolvePlacement(game1, bot=${isBot})`,
          contract.resolvePlacement(1, isBot, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof),
        );
        const hcu = fhevm.computeTransactionHCU(receipt);
        if (hcu.globalHCU > maxPlacementHCU) maxPlacementHCU = hcu.globalHCU;
        if (receipt.gasUsed > maxPlacementGas) maxPlacementGas = receipt.gasUsed;
      }
    }
    console.log(`        MAX resolvePlacement HCU=${maxPlacementHCU} gas=${maxPlacementGas}`);
    const s1 = await contract.getPublicState(1);
    expect(Number(s1.status)).to.eq(STATUS_ACTIVE);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 2n, signers.player);
    await measure("fire", contract.connect(signers.player).fire(2, 0));
    await measure("resolveShot", (async () => {
      const handles = await contract.getPendingShotHandles(2);
      const dec = await publicDecrypt([...handles]);
      return contract.resolveShot(2, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    })());
    {
      const [targeted, targetedHandle, huntHandles] = await contract.getBotTargetHandles(2);
      if (targeted) {
        const dec = await publicDecrypt([targetedHandle]);
        const target = Number(dec.clearValues[targetedHandle] as bigint);
        await measure("botFire(targeted)", contract.botFire(2, target, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof));
      } else {
        const dec = await publicDecrypt([...huntHandles]);
        const target = Number(dec.clearValues[huntHandles[0]] as bigint);
        await measure("botFire(hunt)", contract.botFire(2, target, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof));
      }
    }
    await measure("resolveBotShot", (async () => {
      const handles = await contract.getPendingShotHandles(2);
      const dec = await publicDecrypt([...handles]);
      return contract.resolveBotShot(2, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    })());
  });

  it("plays a full game to a win and reveals both boards afterwards", async function () {
    this.timeout(1200000);
    await contract.connect(signers.player).createGame();
    await deployBothFleets(contract, 1n, signers.player);
    // Fire at every cell in order until the game ends. The player is guaranteed
    // to find all 17 bot cells by cell 99; the bot may win first — either way
    // the game must finish and the reveal must work.
    let rounds = 0;
    for (let cell = 0; cell < 100; cell++) {
      const state = await contract.getPublicState(1);
      if (Number(state.status) === STATUS_FINISHED) break;
      await playRound(contract, 1n, signers.player, cell);
      rounds++;
    }
    const state = await contract.getPublicState(1);
    expect(Number(state.status)).to.eq(STATUS_FINISHED);
    expect(rounds).to.be.lte(100);

    // Reveal: request, decrypt the 34 handles, confirm, then verify.
    // The player's own revealed cells must match their user-decrypted board.
    const ownHandles = await contract.connect(signers.player).getOwnCells(1);
    const ownCells: number[] = [];
    for (const h of ownHandles) {
      ownCells.push(Number(await fhevm.userDecryptEuint(FhevmType.euint8, h, address, signers.player)));
    }
    await (await contract.revealBoards(1)).wait();
    await expect(contract.revealBoards(1)).to.be.revertedWithCustomError(contract, "AlreadyRevealed");
    const revealHandles = await contract.getRevealHandles(1);
    const dec = await publicDecrypt([...revealHandles]);
    const tx = await contract.confirmReveal(1, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
    await tx.wait();
    const [revealedPlayer, revealedBot] = await contract.getRevealedCells(1);
    expect([...revealedPlayer].map(Number).sort((a, b) => a - b)).to.deep.eq([...ownCells].sort((a, b) => a - b));
    const botCells = [...revealedBot].map(Number);
    expect(new Set(botCells).size).to.eq(17);
    expect(botCells.every((c) => c >= 0 && c < 100)).to.eq(true);
    // Every cell the player hit must be one of the bot's revealed cells.
    const finalState = await contract.getPublicState(1);
    for (let cell = 0; cell < 100; cell++) {
      if ((finalState.playerHitMask & (1n << BigInt(cell))) !== 0n) {
        expect(botCells).to.include(cell);
      }
    }
    // If the player won, all 5 bot ships are sunk; if the bot won, all 5 player ships are.
    if (!finalState.winnerIsBot) expect(finalState.sunkBot).to.eq(31);
    else expect(finalState.sunkPlayer).to.eq(31);
  });
});
