// Live Sepolia smoke test for ConfidentialBattleship — RESUMABLE state machine.
// Run:  npx hardhat run scripts/smoke-sepolia.ts --network sepolia
//        RESUME_GAME_ID=3 npx hardhat run scripts/smoke-sepolia.ts --network sepolia
// Each invocation does at most CHUNK_MS of work, then exits 0 with a PAUSED
// log line; the next invocation resumes from on-chain state (no local progress
// file needed - the next unfired cell is read from playerFiredMask, and the
// current phase tells it what to do next). The log file is APPENDED, never
// truncated, so a killed chunk loses no evidence.
// No private key is ever logged. Balance guard: stops if deployer < 0.01 ETH.
import { ethers, fhevm } from "hardhat";
import * as fs from "fs";

const CONTRACT_ADDRESS = "0x18F13AEa969c0692d2200B12326a0dB40Af888e7";
const LOG_FILE = "deployments/smoke-sepolia.log.jsonl";
const STATUS_PLACING = 1;
const STATUS_ACTIVE = 2;
const STATUS_FINISHED = 3;
const PHASE_PLAYER_TURN = 0;
const PHASE_PLAYER_RESOLVING = 1;
const PHASE_BOT_TURN = 2;
const PHASE_BOT_RESOLVING = 3;
const CHUNK_MS = 360_000;

function log(obj: Record<string, unknown>) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...obj });
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + "\n");
}
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Public-decrypt with retry: the relayer lags a few blocks behind a tx and
 *  answers "not authorized" / "not allowed for public decryption" for a while
 *  after it. Retry with backoff. */
async function publicDecryptRetry(handles: string[], label: string) {
  const t0 = Date.now();
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 8; attempt++) {
    try {
      const res = await fhevm.publicDecrypt(handles);
      const ms = Date.now() - t0;
      log({ step: "publicDecrypt", label, attempt, ms, handles: handles.length });
      return {
        handles,
        abiEncodedCleartexts: res.abiEncodedClearValues,
        decryptionProof: res.decryptionProof,
        clearValues: res.clearValues as Record<string, bigint | boolean>,
        ms,
      };
    } catch (e) {
      lastErr = e;
      const msg = e instanceof Error ? e.message.slice(0, 300) : String(e);
      log({ step: "publicDecryptRetry", label, attempt, error: msg });
      await sleep(5000 * attempt);
    }
  }
  throw lastErr;
}

async function measureHCU(receipt: any): Promise<number | null> {
  try {
    const hcu = fhevm.computeTransactionHCU(receipt);
    return Number(hcu.globalHCU);
  } catch {
    return null;
  }
}

async function main() {
  // `hardhat run` does not auto-initialize the fhevm plugin (only `hardhat test` does).
  await fhevm.initializeCLIApi();
  const [player] = await ethers.getSigners();
  const contract = await ethers.getContractAt("ConfidentialBattleship", CONTRACT_ADDRESS, player);
  const balance = async () => Number(ethers.formatEther(await ethers.provider.getBalance(player.address)));
  const deadline = Date.now() + CHUNK_MS;
  const outOfTime = () => Date.now() >= deadline;

  /** Poll public state until it reflects the last mined tx. The public Sepolia
   *  RPC is load-balanced: a view call can hit a node a few blocks behind and
   *  return the PRE-tx phase (seen live: phase 3 right after resolveBotShot
   *  had already set phase 0). Never trust the first read after a tx. */
  async function waitForState(gameId: bigint, label: string, ok: (s: any) => boolean, timeoutMs = 120000) {
    const t0 = Date.now();
    let s = await contract.getPublicState(gameId);
    while (!ok(s)) {
      if (Date.now() - t0 > timeoutMs) {
        log({ step: "waitForStateTimeout", label, status: Number(s.status), phase: Number(s.phase) });
        return s;
      }
      await sleep(3000);
      s = await contract.getPublicState(gameId);
    }
    return s;
  }

  /** Resolve a pending shot with retry: re-decrypt fresh and re-send up to 3
   *  times. A valid payload reverted once live on Sepolia (transient), then
   *  succeeded via staticCall, so retry is the documented fix. */
  async function resolveShotWithRetry(gameId: bigint, label: string, isBot: boolean) {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const handles = await contract.getPendingShotHandles(gameId);
      const dec = await publicDecryptRetry([...handles], `${label} attempt=${attempt}`);
      try {
        const t0 = Date.now();
        const tx = isBot
          ? await contract.resolveBotShot(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof)
          : await contract.resolveShot(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
        const receipt = await tx.wait();
        return { tx, receipt, dec, handles, ms: Date.now() - t0 };
      } catch (e) {
        lastErr = e;
        log({ step: "resolveRetry", label, attempt, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        await sleep(10000);
      }
    }
    throw lastErr;
  }

  /** One bot move: decrypt the target preview, fire, resolve. Returns the bot target. */
  async function doBotMove(gameId: bigint, round: number) {
    let target: number | null = null;
    let botDec: any = null;
    let targeted = false;
    for (let botAttempt = 0; botAttempt < 3 && target === null; botAttempt++) {
      const [tgt, tgtHandle, huntH] = await contract.getBotTargetHandles(gameId);
      targeted = tgt;
      if (targeted) {
        botDec = await publicDecryptRetry([tgtHandle], `botTarget round=${round}`);
        target = Number(botDec.clearValues[tgtHandle] as bigint);
      } else {
        botDec = await publicDecryptRetry([...huntH], `botHunt round=${round}`);
        const targets = huntH.map((h: string) => Number(botDec.clearValues[h] as bigint));
        for (const t of targets) {
          const s = await contract.getPublicState(gameId);
          if ((s.botFiredMask & (1n << BigInt(t))) === 0n) { target = t; break; }
        }
        if (target === null) {
          const tx = await contract.connect(player).botPickTarget(gameId);
          await tx.wait();
          log({ step: "botPickTarget", round, tx: tx.hash });
        }
      }
    }
    if (target === null || !botDec) throw new Error("bot could not pick a target");
    let botFireOk = false;
    let tx: any;
    let receipt: any;
    let t0 = Date.now();
    for (let a = 1; a <= 3 && !botFireOk; a++) {
      try {
        t0 = Date.now();
        tx = await contract.botFire(gameId, target, botDec.handles, botDec.abiEncodedCleartexts, botDec.decryptionProof);
        receipt = await tx.wait();
        botFireOk = true;
      } catch (e) {
        log({ step: "botFireRetry", round, attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        await sleep(10000);
      }
    }
    if (!botFireOk) return null; // stale target/phase - caller re-reads state next loop iteration
    log({ step: "botFire", round, target, targeted, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
    const botShotHandles = await contract.getPendingShotHandles(gameId);
    const res = await resolveShotWithRetry(gameId, `resolveBotShot round=${round}`, true);
    const botHit = res.dec.clearValues[botShotHandles[0]] as boolean;
    log({ step: "resolveBotShot", round, target, botHit, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms });
    return target;
  }

  // ---- Game selection: new game, or resume an existing one ----
  let gameId: bigint;
  if (process.env.RESUME_GAME_ID) {
    gameId = BigInt(process.env.RESUME_GAME_ID);
    log({ step: "start", resume: true, gameId: Number(gameId), player: player.address, contract: CONTRACT_ADDRESS, mock: fhevm.isMock });
  } else {
    gameId = await contract.nextGameId();
    log({ step: "start", resume: false, gameId: Number(gameId), player: player.address, contract: CONTRACT_ADDRESS, mock: fhevm.isMock });
    if (fhevm.isMock) throw new Error("smoke test must run on Sepolia, not mock");
    const t0 = Date.now();
    const tx = await contract.createGame();
    const receipt = await tx.wait();
    log({ step: "createGame", gameId: Number(gameId), tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
  }
  if (fhevm.isMock) throw new Error("smoke test must run on Sepolia, not mock");
  log({ step: "balanceBefore", eth: await balance() });

  // ---- Placement (both fleets) ----
  for (const isBot of [false, true]) {
    let consecutiveFailures = 0;
    while (!outOfTime()) {
      const state = await contract.getPublicState(gameId);
      if (Number(state.status) === STATUS_ACTIVE) break;
      if (Number(state.status) !== STATUS_PLACING) throw new Error(`unexpected status ${state.status} during placement`);
      const handle = await contract.getPendingValidHandle(gameId, isBot).catch(() => null);
      if (handle === null) {
        // No pending candidate: either never started (deploy it) or fleet committed.
        try {
          const t0 = Date.now();
          const tx = await contract.deployFleet(gameId, isBot);
          const receipt = await tx.wait();
          log({ step: "deployFleet", isBot, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
          continue;
        } catch (e) {
          log({ step: "fleetCommitted", isBot });
          break;
        }
      }
      try {
        const dec = await publicDecryptRetry([handle], `resolvePlacement isBot=${isBot}`);
        const t0 = Date.now();
        const tx = await contract.resolvePlacement(gameId, isBot, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
        const receipt = await tx.wait();
        consecutiveFailures = 0;
        log({ step: "resolvePlacement", isBot, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
      } catch (e) {
        consecutiveFailures++;
        log({ step: "resolvePlacementRetry", isBot, consecutiveFailures, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        if (consecutiveFailures >= 3) throw e;
        await sleep(10000);
      }
    }
    if (outOfTime()) { log({ step: "PAUSED", at: "placement", isBot }); return; }
  }
  let state = await waitForState(gameId, "fleetsActive", (s: any) => Number(s.status) === STATUS_ACTIVE);
  if (Number(state.status) !== STATUS_ACTIVE) throw new Error(`fleets did not reach ACTIVE, status=${state.status}`);
  log({ step: "fleetsActive", phase: Number(state.phase) });

  // ---- Rounds: state-machine loop driven by on-chain phase ----
  // The whole iteration is try/catch: Sepolia's load-balanced RPC + relayer
  // throw transient "execution reverted" / lag errors (seen live 30 Nov).
  // On error, sleep and re-read state next iteration; only abort the chunk
  // after 5 consecutive errors. The next chunk resumes from on-chain state.
  let consecutiveErrors = 0;
  while (!outOfTime()) {
    try {
    state = await waitForState(gameId, "roundLoop", (s: any) => Number(s.status) === STATUS_FINISHED || [0, 1, 2, 3].includes(Number(s.phase)));
    if (Number(state.status) === STATUS_FINISHED) break;
    if ((await balance()) < 0.01) throw new Error("balance guard tripped (<0.01 ETH)");
    const phase = Number(state.phase);
    const firedMask = state.playerFiredMask as bigint;
    const rounds = Number(firedMask.toString(2).replace(/0/g, "").length);
    if (phase === PHASE_PLAYER_TURN) {
      let cell = 0;
      while (cell < 100 && (firedMask & (1n << BigInt(cell))) !== 0n) cell++;
      if (cell >= 100) throw new Error("no unfired cell left but game not finished");
      let fireOk = false;
      let tx: any;
      let receipt: any;
      let t0 = Date.now();
      for (let a = 1; a <= 3 && !fireOk; a++) {
        try {
          t0 = Date.now();
          tx = await contract.connect(player).fire(gameId, cell);
          receipt = await tx.wait();
          fireOk = true;
        } catch (e) {
          log({ step: "fireRetry", round: rounds + 1, cell, attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
          await sleep(10000);
        }
      }
      if (!fireOk) continue; // stale phase read most likely - re-read state next loop iteration
      log({ step: "fire", round: rounds + 1, cell, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
    } else if (phase === PHASE_PLAYER_RESOLVING) {
      const handles = await contract.getPendingShotHandles(gameId);
      const res = await resolveShotWithRetry(gameId, `resolveShot`, false);
      const hit = res.dec.clearValues[handles[0]] as boolean;
      const cell = Number(firedMask.toString(2).length); // informational only
      log({ step: "resolveShot", hit, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms });
      void cell;
    } else if (phase === PHASE_BOT_TURN) {
      await doBotMove(gameId, rounds + 1);
    } else if (phase === PHASE_BOT_RESOLVING) {
      const handles = await contract.getPendingShotHandles(gameId);
      const res = await resolveShotWithRetry(gameId, `resolveBotShot`, true);
      const botHit = res.dec.clearValues[handles[0]] as boolean;
      log({ step: "resolveBotShot", botHit, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms });
    }
    consecutiveErrors = 0;
    await sleep(5000); // let Sepolia RPC nodes catch up before the next read
    } catch (e) {
      consecutiveErrors++;
      log({ step: "roundError", consecutiveErrors, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
      if (consecutiveErrors >= 5) throw e;
      await sleep(10000);
    }
  }
  state = await contract.getPublicState(gameId);
  if (Number(state.status) !== STATUS_FINISHED) {
    if (outOfTime()) { log({ step: "PAUSED", at: "rounds", status: Number(state.status), phase: Number(state.phase), playerHits: Number(state.playerHits), botHits: Number(state.botHits) }); return; }
    throw new Error(`game not finished, status=${state.status}`);
  }

  // ---- Reveal ----
  log({ step: "gameFinished", status: Number(state.status), winnerIsBot: state.winnerIsBot, playerHits: Number(state.playerHits), botHits: Number(state.botHits), sunkBot: Number(state.sunkBot), sunkPlayer: Number(state.sunkPlayer) });
  if (!state.revealed) {
    let t0 = Date.now();
    let tx = await contract.revealBoards(gameId);
    let receipt = await tx.wait();
    log({ step: "revealBoards", tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
    const revealHandles = await contract.getRevealHandles(gameId);
    let confirmOk = false;
    for (let a = 1; a <= 3 && !confirmOk; a++) {
      try {
        const dec = await publicDecryptRetry([...revealHandles], `confirmReveal attempt=${a}`);
        t0 = Date.now();
        tx = await contract.confirmReveal(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
        receipt = await tx.wait();
        confirmOk = true;
      } catch (e) {
        log({ step: "confirmRevealRetry", attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        if (a === 3) throw e;
        await sleep(10000);
      }
    }
    log({ step: "confirmReveal", tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0 });
  }
  const [revealedPlayer, revealedBot] = await contract.getRevealedCells(gameId);
  const playerCells = [...revealedPlayer].map(Number);
  const botCells = [...revealedBot].map(Number);
  log({ step: "revealed", playerCells, botCells });
  state = await contract.getPublicState(gameId);
  let hitsVerified = true;
  for (let cell = 0; cell < 100; cell++) {
    if ((state.playerHitMask & (1n << BigInt(cell))) !== 0n && !botCells.includes(cell)) hitsVerified = false;
  }
  log({ step: "verifyReveal", playerCellsDistinct: new Set(playerCells).size, botCellsDistinct: new Set(botCells).size, hitsVerified, winnerIsBot: state.winnerIsBot });
  log({ step: "balanceAfter", eth: await balance() });
  log({ step: "done", gameId: Number(gameId) });
}

main().catch((e) => {
  log({ step: "FAILED", error: e instanceof Error ? e.message.slice(0, 1000) : String(e) });
  process.exitCode = 1;
});
