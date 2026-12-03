// Live Sepolia smoke test for ConfidentialBattleship v4 (stake + single-tx setup +
// merged targeted bot move + locally derived sunk).
// Run:  npx hardhat run scripts/smoke-sepolia-v4.ts --network sepolia
//        RESUME_GAME_ID=1 npx hardhat run scripts/smoke-sepolia-v4.ts --network sepolia
// Plays ONE full vs-Bot game live: createGameAndDeploy (ONE tx: create +
// both fleets, 0 decrypts, 0.001 ETH stake escrowed) -> rounds of player
// salvo + bot salvo (smart targeting, public state only) -> win at 7 hits
// -> stake settles (player win: 0.002 ETH payout; bot win: stake to the
// pool) -> revealBoards -> confirmReveal -> verify revealed cells vs
// public hit masks + the player's own user-decrypted board ("Show my
// ships" path, proven for real here).
// NO onchain sunk checks run during the game: sunk is derived locally from
// the public hit masks + the public zones (hits-in-a-zone == ship length).
// A targeted round costs 3 txs (fire, resolve+botFire, resolveBot); a hunt
// round costs 4 txs (fire, resolve, botFire, resolveBot). Both are counted
// per round and logged.
// Contract address is read from deployments/sepolia-v4.json (v4 deployment).
// Logs every step as JSONL to deployments/smoke-v4.log.jsonl (appended).
// No private key is ever logged. Balance guard: stops if deployer < 0.01 ETH.
// No private key is ever logged. Balance guard: stops if deployer < 0.01 ETH.
// Relayer lag lesson (v1): a mined receipt does NOT mean a handle is
// publicly decryptable yet — publicDecrypt retries with backoff (up to 8
// attempts). The load-balanced public RPC can also return a stale phase
// right after a tx — waitForState polls until the read reflects the tx.
import { ethers, fhevm } from "hardhat";
import { FhevmType } from "@fhevm/hardhat-plugin";
import * as fs from "fs";
import * as path from "path";

const DEPLOYMENT = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia-v4.json"), "utf8"),
);
const CONTRACT_ADDRESS: string = DEPLOYMENT.address;
const LOG_FILE = "deployments/smoke-v4.log.jsonl";
const STATUS_PLACING = 1;
const STATUS_ACTIVE = 2;
const STATUS_FINISHED = 3;
const PHASE_PLAYER_TURN = 0;
const PHASE_PLAYER_RESOLVING = 1;
const PHASE_BOT_TURN = 2;
const PHASE_BOT_RESOLVING = 3;
const BALANCE_FLOOR_ETH = 0.01;
const MAX_ROUNDS = 20;

function log(obj: Record<string, unknown>) {
  const line = JSON.stringify({ t: new Date().toISOString(), ...obj });
  console.log(line);
  fs.appendFileSync(LOG_FILE, line + "\n");
}
function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Transport errors from the public RPC (e.g. undici HeadersTimeoutError
 *  when a request hangs) are thrown asynchronously by the HTTP layer and
 *  ESCAPE try/catch, killing the process outright — seen live 30 Nov 2026
 *  mid-round-1 (bot salvo mined, resolve not yet sent). Log them as FAILED
 *  and exit cleanly instead of dying with a raw stack trace; the game is
 *  resumable from on-chain state with RESUME_GAME_ID=<id>. */
process.on("uncaughtException", (e) => {
  log({ step: "FAILED", error: `uncaughtException: ${e instanceof Error ? e.message.slice(0, 500) : String(e)}`, note: "transient transport error most likely; resume with RESUME_GAME_ID" });
  process.exit(1);
});
process.on("unhandledRejection", (e) => {
  log({ step: "FAILED", error: `unhandledRejection: ${e instanceof Error ? e.message.slice(0, 500) : String(e)}`, note: "transient transport error most likely; resume with RESUME_GAME_ID" });
  process.exit(1);
});

/** Public-decrypt with retry: the relayer lags a few blocks behind a tx and
 *  answers "not authorized" / "not allowed for public decryption" for a while
 *  after it. Retry with backoff; do not fail on the first attempt. */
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
      await sleep(Math.min(3000 * attempt, 12000));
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

/** Smart player targeting from PUBLIC state only: unfired neighbours of hit
 *  cells first (cell order), then a parity scan — even-parity cells first
 *  (every len-2+ ship covers an even cell, so all ships are found after at
 *  most 18 scan shots), then odd-parity cells. Ported from the mock test. */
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

async function main() {
  // `hardhat run` does not auto-initialize the fhevm plugin (only `hardhat test` does).
  await fhevm.initializeCLIApi();
  const [player] = await ethers.getSigners();
  const contract = await ethers.getContractAt("ConfidentialBattleship", CONTRACT_ADDRESS, player);
  const balance = async () => Number(ethers.formatEther(await ethers.provider.getBalance(player.address)));
  const tStart = Date.now();
  const elapsed = () => Math.round((Date.now() - tStart) / 1000);

  /** Poll public state until it reflects the last mined tx. The public Sepolia
   *  RPC is load-balanced: a view call can hit a node a few blocks behind and
   *  return the PRE-tx phase. Never trust the first read after a tx. */
  async function waitForState(gameId: bigint, label: string, ok: (s: any) => boolean, timeoutMs = 120000) {
    const t0 = Date.now();
    let s = await contract.getPublicState(gameId);
    while (!ok(s)) {
      if (Date.now() - t0 > timeoutMs) {
        log({ step: "waitForStateTimeout", label, status: Number(s.status), phase: Number(s.phase) });
        return s;
      }
      await sleep(1000);
      s = await contract.getPublicState(gameId);
    }
    return s;
  }

  /** Resolve a pending salvo with retry: re-decrypt fresh and re-send up to 3
   *  times. Returns the 3 hit bits plus tx/receipt/decrypt info. */
  async function resolveSalvoWithRetry(gameId: bigint, label: string, isBot: boolean) {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const handles = await contract.getPendingSalvoHandles(gameId);
      const dec = await publicDecryptRetry([...handles], `${label} attempt=${attempt}`);
      try {
        const t0 = Date.now();
        const tx = isBot
          ? await contract.resolveBotSalvo(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof)
          : await contract.resolveSalvo(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
        const receipt = await tx.wait();
        const hits = [...handles].map((h) => dec.clearValues[h] as boolean);
        return { tx, receipt, dec, handles, hits, ms: Date.now() - t0 };
      } catch (e) {
        lastErr = e;
        log({ step: "resolveRetry", label, attempt, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        await sleep(10000);
      }
    }
    throw lastErr;
  }

  /** Sunk derived LOCALLY from the public hit mask + the public zones
   *  (v4: no onchain sunk checks run during the game). One ship per zone:
   *  ship 0 (len 3) in rows 0-1, ship 1 (len 2) in rows 2-3, ship 2 (len 2)
   *  in rows 4-5. Hits-in-a-zone == that ship's length means it is sunk.
   *  Returns the sunk bitmask (bit s set when ship s is sunk). */
  function sunkMaskFromHits(hitMask: bigint): number {
    const lens = [3, 2, 2];
    let mask = 0;
    for (let s = 0; s < 3; s++) {
      const r0 = s * 2;
      let hits = 0;
      for (let r = r0; r < r0 + 2; r++) {
        for (let c = 0; c < 6; c++) {
          if ((hitMask & (1n << BigInt(r * 6 + c))) !== 0n) hits++;
        }
      }
      if (hits >= lens[s]) mask |= 1 << s;
    }
    return mask;
  }

  /** One bot move: read the target preview, fire, resolve. */
  async function doBotMove(gameId: bigint, round: number) {
    const t0 = Date.now();
    let targets: number[] | null = null;
    let targeted = false;
    let huntDec: any = null;
    for (let attempt = 0; attempt < 3 && targets === null; attempt++) {
      const [tgt, tgtTargets, huntH] = await contract.getBotTargetHandles(gameId);
      targeted = tgt;
      if (targeted) {
        targets = [...tgtTargets].map(Number);
      } else {
        const dec = await publicDecryptRetry([...huntH], `botHunt round=${round} attempt=${attempt}`);
        const draws = huntH.map((h: string) => Number(dec.clearValues[h] as bigint));
        const s = await contract.getPublicState(gameId);
        const picked: number[] = [];
        for (const d of draws) {
          if ((s.botFiredMask & (1n << BigInt(d))) === 0n && !picked.includes(d)) picked.push(d);
        }
        if (picked.length < 3) {
          log({ step: "botHuntRedraw", round, attempt, draws, picked });
          const tx = await contract.botPickTargets(gameId);
          await tx.wait();
          continue;
        }
        targets = picked;
        huntDec = dec;
      }
    }
    if (targets === null) throw new Error("bot could not pick 3 targets after 3 attempts");
    let fireOk = false;
    let tx: any;
    let receipt: any;
    let fireT0 = Date.now();
    for (let a = 1; a <= 3 && !fireOk; a++) {
      try {
        fireT0 = Date.now();
        tx = targeted
          ? await contract.botFireSalvo(gameId, targets as [number, number, number], [], "0x", "0x")
          : await contract.botFireSalvo(gameId, targets as [number, number, number], huntDec.handles, huntDec.abiEncodedCleartexts, huntDec.decryptionProof);
        receipt = await tx.wait();
        fireOk = true;
      } catch (e) {
        log({ step: "botFireRetry", round, attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        await sleep(10000);
      }
    }
    if (!fireOk) throw new Error("botFireSalvo failed 3 times");
    log({ step: "botFireSalvo", round, targets, targeted, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - fireT0 });
    const res = await resolveSalvoWithRetry(gameId, `resolveBotSalvo round=${round}`, true);
    log({ step: "resolveBotSalvo", round, targets, hits: res.hits, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms, decryptMs: res.dec.ms });
    log({ step: "botMoveMs", round, ms: Date.now() - t0 });
    return { targets, hits: res.hits };
  }

  // ---- Game selection: new game, or resume an existing one ----
  let gameId: bigint;
  let poolBeforeSetup: bigint | null = null; // v4: pool before the new game's setup (null on resume)
  if (process.env.RESUME_GAME_ID) {
    gameId = BigInt(process.env.RESUME_GAME_ID);
    log({ step: "start", resume: true, gameId: Number(gameId), player: player.address, contract: CONTRACT_ADDRESS, mock: fhevm.isMock, elapsedS: elapsed() });
  } else {
    gameId = await contract.nextGameId();
    log({ step: "start", resume: false, gameId: Number(gameId), player: player.address, contract: CONTRACT_ADDRESS, mock: fhevm.isMock, elapsedS: elapsed() });
    if (fhevm.isMock) throw new Error("smoke test must run on Sepolia, not mock");
    if ((await balance()) < BALANCE_FLOOR_ETH) throw new Error("balance guard tripped before start (<0.01 ETH)");
    poolBeforeSetup = await contract.housePool();
    const contractBalBefore = await ethers.provider.getBalance(CONTRACT_ADDRESS);
    const t0 = Date.now();
    const tx = await contract.createGameAndDeploy({ value: ethers.parseEther("0.001") });
    const receipt = await tx.wait();
    // The load-balanced public RPC can return PRE-tx state right after
    // the receipt (a stale node) — the v3 run taught us never to trust
    // the first read. Poll until the stake shows up, up to ~60s.
    let stakePlaced = false;
    let contractBalAfter = contractBalBefore;
    for (let a = 0; a < 12; a++) {
      [stakePlaced] = await contract.getStakeState(gameId);
      contractBalAfter = await ethers.provider.getBalance(CONTRACT_ADDRESS);
      if (stakePlaced && contractBalAfter - contractBalBefore === ethers.parseEther("0.001")) break;
      await sleep(5000);
    }
    log({ step: "createGameAndDeploy", gameId: Number(gameId), tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0, elapsedS: elapsed(), stakeEth: "0.001", stakePlaced, poolBeforeEth: ethers.formatEther(poolBeforeSetup), escrowDeltaEth: ethers.formatEther(contractBalAfter - contractBalBefore) });
    if (!stakePlaced) throw new Error("stake was not placed at setup");
    if (contractBalAfter - contractBalBefore !== ethers.parseEther("0.001")) throw new Error("escrow delta is not 0.001 ETH");
  }
  if (fhevm.isMock) throw new Error("smoke test must run on Sepolia, not mock");
  log({ step: "balanceBefore", eth: await balance(), elapsedS: elapsed() });

  // ---- Placement: v4 games are ACTIVE straight after createGameAndDeploy.
  // Only a resumed game stuck in PLACING (created via the old createGame
  // path) still needs deployFleet per side — and only while PLACING.
  const tPlace0 = Date.now();
  let preState = await contract.getPublicState(gameId);
  if (Number(preState.status) === STATUS_PLACING) {
    for (const isBot of [false, true]) {
      const t0 = Date.now();
      try {
        const tx = await contract.deployFleet(gameId, isBot);
        const receipt = await tx.wait();
        log({ step: "deployFleet", isBot, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0, elapsedS: elapsed() });
      } catch (e) {
        // Fleet already deployed for this side (or game already ACTIVE):
        // re-read state and move on instead of dying.
        log({ step: "deployFleetSkipped", isBot, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
      }
      preState = await contract.getPublicState(gameId);
      if (Number(preState.status) === STATUS_ACTIVE) break;
    }
  } else {
    log({ step: "placementSkipped", status: Number(preState.status), phase: Number(preState.phase), note: "game already past PLACING", elapsedS: elapsed() });
  }
  let state = await contract.getPublicState(gameId);
  if (Number(state.status) === STATUS_FINISHED) {
    // Resumed a game that already finished (e.g. the previous run died
    // after the last salvo): skip the ACTIVE wait entirely and go
    // straight to settlement + reveal below.
    log({ step: "gameAlreadyFinished", status: Number(state.status), note: "resumed a finished game — skipping to settlement + reveal", elapsedS: elapsed() });
  } else {
    state = await waitForState(gameId, "fleetsActive", (s: any) => Number(s.status) === STATUS_ACTIVE);
    if (Number(state.status) !== STATUS_ACTIVE) throw new Error(`fleets did not reach ACTIVE, status=${state.status}`);
    log({ step: "fleetsActive", phase: Number(state.phase), placementMs: Date.now() - tPlace0, elapsedS: elapsed() });
  }

  // ---- Rounds: state-machine loop driven by on-chain phase ----
  let consecutiveErrors = 0;
  let round = 0;
  let roundTxs = 0; // transactions sent in the current round
  let roundMerged: boolean | null = null; // true when the bot fired inside resolveSalvo
  while (true) {
    try {
      state = await waitForState(gameId, "roundLoop", (s: any) => Number(s.status) === STATUS_FINISHED || [0, 1, 2, 3].includes(Number(s.phase)));
      if (Number(state.status) === STATUS_FINISHED) break;
      if ((await balance()) < BALANCE_FLOOR_ETH) throw new Error("balance guard tripped (<0.01 ETH)");
      const phase = Number(state.phase);
      if (phase === PHASE_PLAYER_TURN) {
        round++;
        if (round > MAX_ROUNDS) throw new Error(`game did not finish within ${MAX_ROUNDS} rounds`);
        const tRound0 = Date.now();
        const cells = smartTargets(state.playerFiredMask as bigint, state.playerHitMask as bigint);
        let fireOk = false;
        let tx: any;
        let receipt: any;
        let t0 = Date.now();
        for (let a = 1; a <= 3 && !fireOk; a++) {
          try {
            t0 = Date.now();
            tx = await contract.connect(player).fireSalvo(gameId, cells as [number, number, number]);
            receipt = await tx.wait();
            fireOk = true;
          } catch (e) {
            log({ step: "fireRetry", round, cells, attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
            await sleep(10000);
          }
        }
        if (!fireOk) continue; // stale phase read most likely — re-read state next iteration
        roundTxs = 1; // fireSalvo
        log({ step: "fireSalvo", round, cells, tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0, elapsedS: elapsed() });
        const res = await resolveSalvoWithRetry(gameId, `resolveSalvo round=${round}`, false);
        roundTxs += 1; // resolveSalvo
        log({ step: "resolveSalvo", round, cells, hits: res.hits, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms, decryptMs: res.dec.ms, elapsedS: elapsed() });
        const after = await contract.getPublicState(gameId);
        roundMerged = Number(after.phase) === PHASE_BOT_RESOLVING;
        log({ step: "roundScore", round, playerHits: Number(after.playerHits), botHits: Number(after.botHits), status: Number(after.status), phase: Number(after.phase), merged: roundMerged, roundMs: Date.now() - tRound0, elapsedS: elapsed() });
        // v4: sunk is derived locally from the public hit masks + zones —
        // no onchain sunk check runs. Log the local masks.
        log({ step: "localSunk", round, sunkBotLocal: sunkMaskFromHits(after.playerHitMask as bigint), sunkPlayerLocal: sunkMaskFromHits(after.botHitMask as bigint), elapsedS: elapsed() });
        if (Number(after.status) === STATUS_FINISHED) break;
      } else if (phase === PHASE_PLAYER_RESOLVING) {
        const res = await resolveSalvoWithRetry(gameId, `resolveSalvo (recovered)`, false);
        roundTxs += 1; // resolveSalvo sent from the recovery path
        log({ step: "resolveSalvoRecovered", hits: res.hits, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms, decryptMs: res.dec.ms, elapsedS: elapsed() });
      } else if (phase === PHASE_BOT_TURN) {
        const botMove = await doBotMove(gameId, round);
        roundTxs += 2; // botFireSalvo + resolveBotSalvo
        const after = await contract.getPublicState(gameId);
        log({ step: "localSunk", round, sunkBotLocal: sunkMaskFromHits(after.playerHitMask as bigint), sunkPlayerLocal: sunkMaskFromHits(after.botHitMask as bigint), elapsedS: elapsed() });
        log({ step: "roundDone", round, merged: false, txs: roundTxs, playerHits: Number(after.playerHits), botHits: Number(after.botHits), status: Number(after.status), elapsedS: elapsed() });
      } else if (phase === PHASE_BOT_RESOLVING) {
        const res = await resolveSalvoWithRetry(gameId, `resolveBotSalvo (merged round=${round})`, true);
        roundTxs += 1; // resolveBotSalvo only — the bot fired inside resolveSalvo
        log({ step: "resolveBotSalvo", hits: res.hits, tx: res.tx.hash, gas: Number(res.receipt!.gasUsed), hcu: await measureHCU(res.receipt), ms: res.ms, decryptMs: res.dec.ms, elapsedS: elapsed() });
        const after = await contract.getPublicState(gameId);
        log({ step: "localSunk", round, sunkBotLocal: sunkMaskFromHits(after.playerHitMask as bigint), sunkPlayerLocal: sunkMaskFromHits(after.botHitMask as bigint), elapsedS: elapsed() });
        log({ step: "roundDone", round, merged: true, txs: roundTxs, playerHits: Number(after.playerHits), botHits: Number(after.botHits), status: Number(after.status), elapsedS: elapsed() });
      }
      consecutiveErrors = 0;
      await sleep(5000); // let Sepolia RPC nodes catch up before the next read
    } catch (e) {
      consecutiveErrors++;
      log({ step: "roundError", consecutiveErrors, error: e instanceof Error ? e.message.slice(0, 1000) : String(e), elapsedS: elapsed() });
      if (consecutiveErrors >= 5) throw e;
      await sleep(10000);
    }
  }

  state = await contract.getPublicState(gameId);
  if (Number(state.status) !== STATUS_FINISHED) throw new Error(`game not finished, status=${state.status}`);
  // sunkBot/sunkPlayer stay 0 onchain in v4 (no sunk checks run) — the local
  // masks are the real sunk state.
  log({ step: "gameFinished", rounds: round, winnerIsBot: state.winnerIsBot, playerHits: Number(state.playerHits), botHits: Number(state.botHits), sunkBotLocal: sunkMaskFromHits(state.playerHitMask as bigint), sunkPlayerLocal: sunkMaskFromHits(state.botHitMask as bigint), sunkBotOnchain: Number(state.sunkBot), sunkPlayerOnchain: Number(state.sunkPlayer), elapsedS: elapsed() });

  // ---- Stake settlement (v4): exactly one Payout (player win) or one
  // StakeForfeited (bot win), stake settled, pool moved the right way. ----
  {
    const [stakePlaced, stakeSettled] = await contract.getStakeState(gameId);
    const poolAfter = await contract.housePool();
    // Scope the log queries: the public RPC caps eth_getLogs ranges
    // (publicnode: 50k blocks) and an unscoped queryFilter fails.
    const fromBlock = DEPLOYMENT.deployBlock ?? 0;
    const payouts = await contract.queryFilter(contract.filters.Payout(gameId), fromBlock);
    const forfeits = await contract.queryFilter(contract.filters.StakeForfeited(gameId), fromBlock);
    log({ step: "stakeSettled", stakePlaced, stakeSettled, winnerIsBot: state.winnerIsBot, payouts: payouts.map((e: any) => ({ payout: ethers.formatEther(e.args.payout), reward: ethers.formatEther(e.args.reward) })), forfeits: forfeits.map((e: any) => ethers.formatEther(e.args.amount)), poolBeforeEth: poolBeforeSetup === null ? null : ethers.formatEther(poolBeforeSetup), poolAfterEth: ethers.formatEther(poolAfter), elapsedS: elapsed() });
    if (!stakePlaced || !stakeSettled) throw new Error("stake was not placed+settled");
    if (state.winnerIsBot) {
      if (payouts.length !== 0 || forfeits.length !== 1) throw new Error("bot win must forfeit exactly once, no payout");
      if (poolBeforeSetup !== null && poolAfter - poolBeforeSetup !== ethers.parseEther("0.001")) throw new Error("bot win must add 0.001 ETH to the pool");
    } else {
      if (payouts.length !== 1 || forfeits.length !== 0) throw new Error("player win must pay out exactly once, no forfeit");
      if (payouts[0].args.payout !== ethers.parseEther("0.002")) throw new Error("player win payout must be 0.002 ETH");
      if (poolBeforeSetup !== null && poolBeforeSetup - poolAfter !== ethers.parseEther("0.001")) throw new Error("player win must take 0.001 ETH reward from the pool");
    }
  }

  // ---- Reveal ----
  if (!state.revealed) {
    const t0 = Date.now();
    const tx = await contract.revealBoards(gameId);
    const receipt = await tx.wait();
    log({ step: "revealBoards", tx: tx.hash, gas: Number(receipt!.gasUsed), hcu: await measureHCU(receipt), ms: Date.now() - t0, elapsedS: elapsed() });
    const revealHandles = await contract.getRevealHandles(gameId);
    let confirmOk = false;
    let tx2: any;
    let receipt2: any;
    for (let a = 1; a <= 3 && !confirmOk; a++) {
      try {
        const dec = await publicDecryptRetry([...revealHandles], `confirmReveal attempt=${a}`);
        const t1 = Date.now();
        tx2 = await contract.confirmReveal(gameId, dec.handles, dec.abiEncodedCleartexts, dec.decryptionProof);
        receipt2 = await tx2.wait();
        confirmOk = true;
        log({ step: "confirmReveal", tx: tx2.hash, gas: Number(receipt2!.gasUsed), hcu: await measureHCU(receipt2), ms: Date.now() - t1, decryptMs: dec.ms, elapsedS: elapsed() });
      } catch (e) {
        log({ step: "confirmRevealRetry", attempt: a, error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
        if (a === 3) throw e;
        await sleep(10000);
      }
    }
  }
  const [revealedPlayer, revealedBot] = await contract.getRevealedCells(gameId);
  const playerCells = [...revealedPlayer].map(Number);
  const botCells = [...revealedBot].map(Number);
  log({ step: "revealed", playerCells, botCells, elapsedS: elapsed() });
  state = await contract.getPublicState(gameId);
  let hitsVerified = true;
  for (let cell = 0; cell < 36; cell++) {
    if ((state.playerHitMask & (1n << BigInt(cell))) !== 0n && !botCells.includes(cell)) hitsVerified = false;
    if ((state.botHitMask & (1n << BigInt(cell))) !== 0n && !playerCells.includes(cell)) hitsVerified = false;
  }
  // Verify revealed player cells match the player's own user-decrypted board.
  let ownBoardMatch: boolean | null = null;
  try {
    const ownHandles = await contract.getOwnCells(gameId);
    const ownDecrypted: number[] = [];
    for (const h of ownHandles) {
      const v = await fhevm.userDecryptEuint(FhevmType.euint8, h, CONTRACT_ADDRESS, player);
      ownDecrypted.push(Number(v));
    }
    ownBoardMatch = JSON.stringify([...ownDecrypted].sort((a, b) => a - b)) === JSON.stringify([...playerCells].sort((a, b) => a - b));
    log({ step: "verifyOwnBoard", ownDecrypted, ownBoardMatch, elapsedS: elapsed() });
  } catch (e) {
    log({ step: "verifyOwnBoardFailed", error: e instanceof Error ? e.message.slice(0, 300) : String(e) });
  }
  // Verify the locally derived sunk masks against the revealed boards: a
  // ship is sunk iff every one of its revealed cells was hit.
  const shipCells = (cells: number[]): number[][] => {
    // cells are the 7 revealed fleet cells; group them into ships by zone
    // (ship 0 rows 0-1, ship 1 rows 2-3, ship 2 rows 4-5).
    const ships: number[][] = [[], [], []];
    for (const c of cells) ships[Math.floor(Math.floor(c / 6) / 2)].push(c);
    return ships;
  };
  const sunkFromReveal = (fleetCells: number[], hitMask: bigint): number => {
    let mask = 0;
    shipCells(fleetCells).forEach((ship, s) => {
      if (ship.length > 0 && ship.every((c) => (hitMask & (1n << BigInt(c))) !== 0n)) mask |= 1 << s;
    });
    return mask;
  };
  const sunkBotFromReveal = sunkFromReveal(botCells, state.playerHitMask as bigint);
  const sunkPlayerFromReveal = sunkFromReveal(playerCells, state.botHitMask as bigint);
  const sunkBotLocal = sunkMaskFromHits(state.playerHitMask as bigint);
  const sunkPlayerLocal = sunkMaskFromHits(state.botHitMask as bigint);
  log({ step: "verifySunk", sunkBotLocal, sunkBotFromReveal, sunkBotMatch: sunkBotLocal === sunkBotFromReveal, sunkPlayerLocal, sunkPlayerFromReveal, sunkPlayerMatch: sunkPlayerLocal === sunkPlayerFromReveal, elapsedS: elapsed() });
  log({ step: "verifyReveal", playerCellsDistinct: new Set(playerCells).size, botCellsDistinct: new Set(botCells).size, hitsVerified, ownBoardMatch, winnerIsBot: state.winnerIsBot, elapsedS: elapsed() });
  log({ step: "balanceAfter", eth: await balance(), elapsedS: elapsed() });
  log({ step: "done", gameId: Number(gameId), rounds: round, winnerIsBot: state.winnerIsBot, totalWallClockS: elapsed() });
}

main().catch((e) => {
  const detail = e instanceof Error ? { message: e.message.slice(0, 1000), code: (e as any).code, reason: (e as any).reason } : String(e);
  log({ step: "FAILED", error: typeof detail === "string" ? detail : JSON.stringify(detail) });
  process.exitCode = 1;
});
