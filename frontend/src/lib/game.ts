import { useCallback, useRef, useState } from 'react';
import { BrowserProvider, Contract, formatEther, parseEther } from 'ethers';
import type { EventLog } from 'ethers';
import type { Eip1193Provider, TransactionResponse } from 'ethers';
import {
  BOARD_CELLS,
  CONTRACT_ABI,
  CONTRACT_ADDRESS,
  SEPOLIA_CHAIN_ID,
  SEPOLIA_CHAIN_ID_HEX,
  SEPOLIA_CHAIN_PARAMS,
} from './abi';
import {
  publicDecryptWithRetry,
  readPublicState,
  sleep,
  userDecryptOwnCells,
  waitForState,
} from './fhe';
import type { PublicDecryptResult, PublicState } from './fhe';

// useGame — the onchain driver for Confidential Battleship v2 (6x6, salvo).
// Ports the proven live flow from scripts/smoke-sepolia-v2.ts, with setup in
// ONE transaction: createGameAndDeploy (create + both fleets, 0 decrypts)
// -> player salvo (fire -> public-decrypt -> resolve, retrying on
// stale-phase reverts) -> sunk derived locally from hit cells (no onchain
// sunk check during rounds) -> automatic bot move (targeted
// plaintext targets, or hunt draws decrypted + picked) -> win at 7 hits ->
// revealBoards -> confirmReveal.
// Live Sepolia timings (docs/GAS.md): decrypt avg 5.1s, player salvo ~28s,
// bot move ~31s, placement ~24s, full game ~12-18 min — so every step sets
// busy/progress text and tolerates slow inclusion + stale RPC reads.
// The hook never crashes on a best-effort step (own-fleet decrypt, sunk
// checks): those log and the game continues.

// ---------------------------------------------------------------------------
// Contract constants (mirror ConfidentialBattleship.sol)
// ---------------------------------------------------------------------------
const STATUS_PLACING = 1;
const STATUS_ACTIVE = 2;
const STATUS_FINISHED = 3;
const STATUS_ABANDONED = 4;
export const PHASE_PLAYER_TURN = 0;
const PHASE_PLAYER_RESOLVING = 1;
const PHASE_BOT_TURN = 2;
const PHASE_BOT_RESOLVING = 3;

/** Ship names in fleet order, for sunk announcements. */
export const SHIP_NAMES = ['Flagship (3)', 'Raider (2)', 'Sloop (2)'];

/** The stake (v4): 0.001 ETH per live game, win pays 0.002 back. */
export const STAKE_ETH = '0.001';
export const WIN_PAYOUT_ETH = '0.002';

/** Demo ZAMA (v4): virtual credits, no wallet, no chain. */
export const DEMO_ZAMA_START = 100;
export const DEMO_ZAMA_STAKE = 10;
export const DEMO_ZAMA_WIN = 20;
const DEMO_ZAMA_KEY = 'battleshipz-demo-zama-v1';

export function loadDemoZama(): number {
  try {
    const raw = window.localStorage.getItem(DEMO_ZAMA_KEY);
    const n = raw === null ? DEMO_ZAMA_START : Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 10000 ? n : DEMO_ZAMA_START;
  } catch {
    return DEMO_ZAMA_START;
  }
}

function saveDemoZama(n: number): void {
  try {
    window.localStorage.setItem(DEMO_ZAMA_KEY, String(n));
  } catch {
    // Private mode or blocked storage — the demo still plays, the
    // balance just does not survive a reload.
  }
}

/** Typed view of the game contract (ethers v6 `Contract` declares none of
 *  these methods, so the wrapper is cast once at construction). */
export type BattleshipContract = Contract & {
  createGame(): Promise<TransactionResponse>;
  createGameAndDeploy(overrides?: { value?: bigint }): Promise<TransactionResponse>;
  fundPool(overrides?: { value?: bigint }): Promise<TransactionResponse>;
  housePool(): Promise<bigint>;
  getStakeState(gameId: bigint): Promise<[boolean, boolean]>;
  deployFleet(gameId: bigint, isBot: boolean): Promise<TransactionResponse>;
  fireSalvo(
    gameId: bigint,
    cells: [number, number, number],
  ): Promise<TransactionResponse>;
  resolveSalvo(
    gameId: bigint,
    handles: string[],
    abiEncodedCleartexts: string,
    decryptionProof: string,
  ): Promise<TransactionResponse>;
  botFireSalvo(
    gameId: bigint,
    targets: [number, number, number],
    handles: string[],
    abiEncodedCleartexts: string,
    decryptionProof: string,
  ): Promise<TransactionResponse>;
  resolveBotSalvo(
    gameId: bigint,
    handles: string[],
    abiEncodedCleartexts: string,
    decryptionProof: string,
  ): Promise<TransactionResponse>;
  botPickTargets(gameId: bigint): Promise<TransactionResponse>;
  checkSunk(gameId: bigint, isBotFleet: boolean): Promise<TransactionResponse>;
  resolveSunk(
    gameId: bigint,
    handles: string[],
    abiEncodedCleartexts: string,
    decryptionProof: string,
  ): Promise<TransactionResponse>;
  revealBoards(gameId: bigint): Promise<TransactionResponse>;
  confirmReveal(
    gameId: bigint,
    handles: string[],
    abiEncodedCleartexts: string,
    decryptionProof: string,
  ): Promise<TransactionResponse>;
  nextGameId(): Promise<bigint>;
  getPublicState(gameId: bigint): Promise<unknown[]>;
  getPendingSalvoHandles(gameId: bigint): Promise<string[]>;
  getBotTargetHandles(
    gameId: bigint,
  ): Promise<[boolean, number[], string[]]>;
  getPendingSunkHandles(
    gameId: bigint,
  ): Promise<[boolean, boolean, string[]]>;
  getRevealHandles(gameId: bigint): Promise<string[]>;
  getRevealedCells(gameId: bigint): Promise<[number[], number[]]>;
  getOwnCells(gameId: bigint): Promise<string[]>;
};

// ---------------------------------------------------------------------------
// Mask helpers — public shot history is stored onchain as 36-bit uint64 masks
// (bit i = cell i). Fired/hit cell arrays are derived from the masks.
// ---------------------------------------------------------------------------
export function maskToCells(mask: bigint): number[] {
  const cells: number[] = [];
  for (let i = 0; i < BOARD_CELLS; i++) {
    if (((mask >> BigInt(i)) & 1n) === 1n) cells.push(i);
  }
  return cells;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300);
}

/** Dig an EIP-1193 error code out of ethers v6's wrapping: the thrown
 *  error's own code is usually UNKNOWN_ERROR, with the real RPC code
 *  (4902 chain missing, 4001 user rejected) nested at error/info.error.
 *  Checking only e.code === 4902 misses it — that was the live bug:
 *  wallets without Sepolia failed to connect with "could not coalesce
 *  error" instead of being offered the chain. */
function nestedRpcCode(e: unknown): number | undefined {
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'number') return code;
    if (typeof code === 'string' && /^\d+$/.test(code)) return Number(code);
    cur =
      (cur as { error?: unknown }).error ??
      (cur as { info?: unknown }).info ??
      (cur as { data?: unknown }).data;
  }
  return undefined;
}

/** Count the set bits in a 3-ship sunk bitmask — the HUD must show a
 *  COUNT ("sunk 2/3"), never the raw mask value ("sunk 5/3"). */
export function countSunk(sunkMask: number): number {
  let n = 0;
  for (let s = 0; s < 3; s++) if (((sunkMask >> s) & 1) === 1) n++;
  return n;
}

/**
 * Cells of the ships a sunk-mask says are sunk, derived from hit cells.
 * Zones are public row bands by design (ship s lives in rows
 * [2s, 2s+1]) with one ship per zone, so every hit cell inside a sunk
 * ship's zone belongs to that ship. The UI draws the burning wreck
 * over those cells: the player sees a sunk enemy ship without the
 * contract ever revealing the live fleet's positions.
 */
export function sunkShipCells(hitCells: number[], sunkMask: number): number[] {
  const out: number[] = [];
  for (let s = 0; s < 3; s++) {
    if (((sunkMask >> s) & 1) === 0) continue;
    const r0 = 2 * s;
    const r1 = 2 * s + 1;
    for (const c of hitCells) {
      const row = Math.floor(c / 6);
      if (row === r0 || row === r1) out.push(c);
    }
  }
  return out;
}

/**
 * Sunk bitmask derived LOCALLY from hit cells — no onchain check needed.
 * Zones are public row bands (ship s lives in rows [2s, 2s+1]) with
 * exactly one ship per zone, so hits-in-a-zone == that ship's length
 * means the ship is sunk. Ship lengths are 3, 2, 2. The win is by hit
 * count (7), not by sinking, so this is purely display + announcements:
 * the HUD counts, the burning-wreck display and the "X sunk!" log lines
 * all read this instead of the contract's sunk bitmask. Rounds used to
 * run checkSunk + resolveSunk onchain after every hit (2 extra txs + a
 * public decrypt per round); that is gone — sunkCheckBestEffort below
 * is kept for manual re-checks only.
 */
export function sunkMaskFromHits(hitCells: number[]): number {
  const lengths = [3, 2, 2];
  let mask = 0;
  for (let s = 0; s < 3; s++) {
    const r0 = 2 * s;
    const r1 = 2 * s + 1;
    let hitsInZone = 0;
    for (const c of hitCells) {
      const row = Math.floor(c / 6);
      if (row === r0 || row === r1) hitsInZone++;
    }
    if (hitsInZone >= lengths[s]) mask |= 1 << s;
  }
  return mask;
}

/** Names of ships sunk in `after` that were not sunk in `before`. */
export function newlySunkNames(beforeMask: number, afterMask: number): string[] {
  const out: string[] = [];
  for (let s = 0; s < 3; s++) {
    if (((beforeMask >> s) & 1) === 0 && ((afterMask >> s) & 1) === 1) {
      out.push(SHIP_NAMES[s]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// View type — EXACT interface consumed by the UI (src/App.tsx). Do not change.
// ---------------------------------------------------------------------------
export type GameView = { status: 'idle'|'placing'|'active'|'finished'|'abandoned'; phase: number; playerHits: number; botHits: number; sunkBot: number; sunkPlayer: number; winnerIsBot: boolean|null; revealed: boolean; playerFired: number[]; botFired: number[]; playerHitsCells: number[]; botHitsCells: number[]; myShips: number[]; revealedBotShips: number[]; revealedMyShips: number[]; busy: string|null; progress: number; log: string[]; gameId: number|null; connected: boolean; address: string|null; stake: string|null; pool: string|null; payout: string|null; zamaBalance: number|null; };

const initialView: GameView = {
  status: 'idle',
  phase: PHASE_PLAYER_TURN,
  playerHits: 0,
  botHits: 0,
  sunkBot: 0,
  sunkPlayer: 0,
  winnerIsBot: null,
  revealed: false,
  playerFired: [],
  botFired: [],
  playerHitsCells: [],
  botHitsCells: [],
  myShips: [],
  revealedBotShips: [],
  revealedMyShips: [],
  busy: null,
  progress: 0,
  log: [],
  gameId: null,
  connected: false,
  address: null,
  stake: null,
  pool: null,
  payout: null,
  zamaBalance: null,
};

function statusFromChain(status: number): GameView['status'] {
  if (status === STATUS_PLACING) return 'placing';
  if (status === STATUS_ACTIVE) return 'active';
  if (status === STATUS_FINISHED) return 'finished';
  if (status === STATUS_ABANDONED) return 'abandoned';
  return 'idle';
}

export function useGame(): { view: GameView; connect(): Promise<void>; newGame(): Promise<void>; setupGame(): Promise<void>; autoDeploy(): Promise<void>; showMyShips(): Promise<void>; startGame(): Promise<void>; toggleCell(c:number): void; selected: number[]; fireSalvo(): Promise<{ botTargets: number[] } | null>; reveal(): Promise<void>; playAgain(): void; } {
  const [view, setView] = useState<GameView>(initialView);
  const [selected, setSelected] = useState<number[]>([]);
  // Refs mirror the state async flows need without stale closures.
  const viewRef = useRef<GameView>(initialView);
  const selectedRef = useRef<number[]>([]);
  const contractRef = useRef<BattleshipContract | null>(null);
  const gameIdRef = useRef<bigint | null>(null);
  const busyRef = useRef(false);

  const updateView = (patch: Partial<GameView>) => {
    viewRef.current = { ...viewRef.current, ...patch };
    setView(viewRef.current);
  };

  const pushLog = (msg: string) => {
    const log = [...viewRef.current.log.slice(-99), msg];
    updateView({ log });
  };

  const setBusy = (busy: string | null, progress = 0) => {
    updateView({ busy, progress });
  };

  /** Read on-chain state and sync it into the view. Returns null with no game. */
  const refreshState = async (): Promise<PublicState | null> => {
    const contract = contractRef.current;
    const gameId = gameIdRef.current;
    if (!contract || gameId === null) return null;
    const s = await readPublicState(contract, gameId);
    updateView({
      status: statusFromChain(s.status),
      phase: s.phase,
      playerHits: s.playerHits,
      botHits: s.botHits,
      sunkBot: s.sunkBot,
      sunkPlayer: s.sunkPlayer,
      winnerIsBot: s.status === STATUS_FINISHED ? s.winnerIsBot : null,
      revealed: s.revealed,
      playerFired: maskToCells(s.playerFiredMask),
      botFired: maskToCells(s.botFiredMask),
      playerHitsCells: maskToCells(s.playerHitMask),
      botHitsCells: maskToCells(s.botHitMask),
    });
    return s;
  };

  const requireContract = (): BattleshipContract => {
    const contract = contractRef.current;
    if (!contract) throw new Error('Connect your wallet first.');
    return contract;
  };

  const requireGameId = (): bigint => {
    const gameId = gameIdRef.current;
    if (gameId === null) throw new Error('No game yet — create one first.');
    return gameId;
  };

  // -- Resolve a pending salvo, retrying like the smoke script: re-decrypt
  //    fresh and re-send up to 3 times. If the phase has already moved on
  //    (a previous attempt's tx landed but its wait() threw), return
  //    hits: null and let the caller read the result from the masks.
  //    `onDecrypted` (v4, optimistic UI): called the moment the hit bits
  //    are decrypted, BEFORE the resolve tx confirms — the caller paints
  //    the hits/misses on the board right away instead of waiting for the
  //    confirmation. The next refreshState() overwrites the view with
  //    chain truth, so a failed tx can never leave a wrong board behind.
  const resolveSalvoWithRetry = async (
    contract: BattleshipContract,
    gameId: bigint,
    label: string,
    isBot: boolean,
    onDecrypted?: (hits: boolean[]) => void,
  ): Promise<{ hits: boolean[] | null }> => {
    const expectedPhase = isBot ? PHASE_BOT_RESOLVING : PHASE_PLAYER_RESOLVING;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const s = await readPublicState(contract, gameId);
      if (s.status !== STATUS_ACTIVE || s.phase !== expectedPhase) {
        return { hits: null };
      }
      const handles = await contract.getPendingSalvoHandles(gameId);
      const dec = await publicDecryptWithRetry(
        [...handles],
        `${label} attempt=${attempt}`,
      );
      const hits = [...handles].map((h) => dec.clearValues[h as `0x${string}`] as boolean);
      if (onDecrypted) onDecrypted(hits);
      try {
        const tx = isBot
          ? await contract.resolveBotSalvo(
              gameId,
              dec.handles,
              dec.abiEncodedCleartexts,
              dec.decryptionProof,
            )
          : await contract.resolveSalvo(
              gameId,
              dec.handles,
              dec.abiEncodedCleartexts,
              dec.decryptionProof,
            );
        await tx.wait();
        return { hits };
      } catch (e) {
        lastErr = e;
        pushLog(`${label} retry ${attempt}: ${errMsg(e)}`);
        await sleep(10000);
      }
    }
    throw lastErr;
  };

  // -- Lazy sunk check (cosmetic: win is by hit count, not by sinking).
  //    Best-effort: any failure is logged and the game continues.
  //    NOT called during rounds any more — sunk is derived locally from
  //    hits (sunkMaskFromHits). Kept so a manual onchain re-check stays
  //    one call away, and so the contract's checkSunk/resolveSunk stay
  //    exercised from the frontend. ---------------------------------------
  const sunkCheckBestEffort = async (
    contract: BattleshipContract,
    gameId: bigint,
    isBotFleet: boolean,
    label: string,
  ): Promise<void> => {
    try {
      setBusy('Checking sunk ships...', 75);
      const tx = await contract.checkSunk(gameId, isBotFleet);
      await tx.wait();
      let handles: string[];
      try {
        const [, , h] = await contract.getPendingSunkHandles(gameId);
        handles = [...h];
      } catch {
        // Stale RPC node may not see the checkSunk tx yet — one retry.
        await sleep(5000);
        const [, , h] = await contract.getPendingSunkHandles(gameId);
        handles = [...h];
      }
      const dec = await publicDecryptWithRetry(
        handles,
        `resolveSunk ${label}`,
      );
      const tx2 = await contract.resolveSunk(
        gameId,
        dec.handles,
        dec.abiEncodedCleartexts,
        dec.decryptionProof,
      );
      await tx2.wait();
      const sunk = handles.map((h) => dec.clearValues[h as `0x${string}`] as boolean);
      const names = sunk
        .map((b, i) => (b ? SHIP_NAMES[i] : null))
        .filter(Boolean);
      pushLog(
        `Sunk check (${label}): ${names.length ? names.join(', ') + ' sunk!' : 'no new sinking'}`,
      );
      await refreshState();
    } catch (e) {
      pushLog(`Sunk check skipped (${label}): ${errMsg(e)}`);
    }
  };

  // Referenced so the helper above stays in the build (noUnusedLocals);
  // it is deliberately not called during rounds any more.
  void sunkCheckBestEffort;

  // -- Read the stake outcome after a game finishes (v4): the Payout
  //    event says exactly what the player got, the pool is re-read for
  //    the HUD. Best-effort — a failed read leaves payout null and the
  //    game still shows the win/loss.
  const readStakeResult = async (
    contract: BattleshipContract,
    gameId: bigint,
  ): Promise<void> => {
    try {
      const pool = await contract.housePool();
      const v = viewRef.current;
      if (v.status !== 'finished') {
        updateView({ pool: `${formatEther(pool)} ETH` });
        return;
      }
      if (v.winnerIsBot === false) {
        // Scope the log query to recent blocks: public RPCs cap
        // eth_getLogs ranges (publicnode: 50k blocks) and an unscoped
        // queryFilter fails. The payout just happened, so the last
        // 2000 blocks always cover it.
        let fromBlock = 0;
        try {
          const provider = (
            contract.runner as unknown as {
              provider?: { getBlockNumber: () => Promise<number> };
            } | null
          )?.provider;
          if (provider) {
            const latest = await provider.getBlockNumber();
            fromBlock = Math.max(0, latest - 2000);
          }
        } catch {
          // Fall back to an unscoped query.
        }
        const events = await contract.queryFilter(contract.filters.Payout(gameId), fromBlock);
        const payoutEth =
          events.length > 0
            ? formatEther((events[0] as EventLog).args.payout as bigint)
            : WIN_PAYOUT_ETH;
        updateView({ pool: `${formatEther(pool)} ETH`, payout: `${payoutEth} ETH` });
        pushLog(`You won ${payoutEth} ETH — stake back plus the reward.`);
      } else {
        updateView({ pool: `${formatEther(pool)} ETH`, payout: `Stake lost — ${STAKE_ETH} ETH to the house pool` });
        pushLog(`Bot wins — your ${STAKE_ETH} ETH stake goes to the house pool.`);
      }
    } catch (e) {
      pushLog(`Could not read the stake result: ${errMsg(e)}`);
    }
  };

  // -- One automatic bot move: preview targets -> fire -> resolve. -------
  // Returns the 3 cells the bot fired at, so the UI can replay them
  // landing on the player's fleet one by one (instead of just showing
  // the result already there).
  // `merged` = the bot already fired inside resolveSalvo (targeted mode
  // only — see the contract's _fireBotSalvo): skip the target picking and
  // the botFireSalvo tx entirely, read the targets for the replay, and go
  // straight to the resolve. Hunt mode always calls with merged=false.
  const doBotMove = async (
    contract: BattleshipContract,
    gameId: bigint,
    merged = false,
  ): Promise<number[]> => {
    setBusy('Bot is firing...', 60);
    // Sunk mask BEFORE the bot's salvo, from the public hit history —
    // sunk is derived locally now, so the diff below announces sinkings
    // with no onchain check.
    const prevSunkPlayer = sunkMaskFromHits(viewRef.current.botHitsCells);
    let targets: number[] | null = null;
    let targeted = false;
    if (merged) {
      // The bot fired in the same tx as resolveSalvo. Its targets stay
      // readable via getBotTargetHandles until resolveBotSalvo clears the
      // preview — read them for the replay; nothing to fire here.
      const [tgt, tgtTargets] = await contract.getBotTargetHandles(gameId);
      if (!tgt) throw new Error('Merged bot move must be targeted mode');
      targeted = true;
      targets = [...tgtTargets].map(Number);
      pushLog(`Bot fired at ${targets.join(', ')} (targeted, in the same tx as your resolve)`);
    } else {
      let huntDec: PublicDecryptResult | null = null;
      for (let attempt = 0; attempt < 3 && targets === null; attempt++) {
      const [tgt, tgtTargets, huntH] =
        await contract.getBotTargetHandles(gameId);
      targeted = tgt;
      if (targeted) {
        targets = [...tgtTargets].map(Number);
      } else {
        const dec = await publicDecryptWithRetry(
          [...huntH],
          `botHunt attempt=${attempt}`,
        );
        const draws = huntH.map((h) => Number(dec.clearValues[h as `0x${string}`] as bigint));
        const s = await readPublicState(contract, gameId);
        const picked: number[] = [];
        for (const d of draws) {
          if (
            ((s.botFiredMask >> BigInt(d)) & 1n) === 0n &&
            !picked.includes(d)
          ) {
            picked.push(d);
          }
        }
        if (picked.length < 3) {
          pushLog(`Bot hunt redraw: draws ${draws} -> picked ${picked}`);
          const tx = await contract.botPickTargets(gameId);
          await tx.wait();
          continue;
        }
        targets = picked;
        huntDec = dec;
      }
    }
    if (targets === null) {
      throw new Error('Bot could not pick 3 targets after 3 attempts');
    }
    const cells = targets as [number, number, number];
    let fireOk = false;
    for (let a = 1; a <= 3 && !fireOk; a++) {
      try {
        const tx = targeted
          ? await contract.botFireSalvo(gameId, cells, [], '0x', '0x')
          : await contract.botFireSalvo(
              gameId,
              cells,
              huntDec!.handles,
              huntDec!.abiEncodedCleartexts,
              huntDec!.decryptionProof,
            );
        await tx.wait();
        fireOk = true;
      } catch (e) {
        pushLog(`botFire retry ${a}: ${errMsg(e)}`);
        await sleep(10000);
      }
    }
    if (!fireOk) throw new Error('botFireSalvo failed 3 times');
    pushLog(`Bot fired at ${targets.join(', ')} (${targeted ? 'targeted' : 'hunt'})`);
    }
    await waitForState(
      contract,
      gameId,
      (st) =>
        st.phase === PHASE_BOT_RESOLVING || st.status === STATUS_FINISHED,
      'botFire -> BOT_RESOLVING',
    );
    setBusy('Decrypting hit/miss...', 80);
    const prevBotHits = viewRef.current.botHits;
    // Optimistic UI (v4): paint the bot's hits the moment the bits are
    // decrypted, before the resolve tx confirms. refreshState() below
    // overwrites with chain truth.
    const applyBotHits = (hits: boolean[]) => {
      const v = viewRef.current;
      const merge = (arr: number[], add: number[]) => [...new Set([...arr, ...add])];
      const hitCells = targets.filter((_, i) => hits[i]);
      const newBotHitsCells = merge(v.botHitsCells, hitCells);
      updateView({
        botFired: merge(v.botFired, targets),
        botHitsCells: newBotHitsCells,
        botHits: newBotHitsCells.length,
        sunkPlayer: sunkMaskFromHits(newBotHitsCells),
      });
    };
    const res = await resolveSalvoWithRetry(
      contract,
      gameId,
      'resolveBotSalvo',
      true,
      applyBotHits,
    );
    const s = await waitForState(
      contract,
      gameId,
      (st) =>
        st.phase === PHASE_PLAYER_TURN || st.status === STATUS_FINISHED,
      'resolveBotSalvo -> PLAYER_TURN/FINISHED',
    );
    await refreshState();
    const botHit = res.hits
      ? res.hits.some(Boolean)
      : s.botHits > prevBotHits;
    if (botHit) {
      pushLog(`Bot hit ${res.hits ? res.hits.filter(Boolean).length : 'a'} ship cell(s)!`);
      // Announce any ship the bot just sank, from the local hit history.
      const names = newlySunkNames(prevSunkPlayer, sunkMaskFromHits(viewRef.current.botHitsCells));
      if (names.length) pushLog(`${names.join(', ')} sunk!`);
    }
    if (s.status === STATUS_FINISHED) {
      pushLog(s.winnerIsBot ? 'Bot wins. Reveal the boards to see how.' : 'You win!');
      await readStakeResult(contract, gameId);
    }
    return targets;
  };

  // -- Public actions -------------------------------------------------------

  const connect = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Connecting wallet...', 5);
    try {
      const ethereum = (window as unknown as { ethereum?: unknown }).ethereum;
      if (!ethereum) {
        throw new Error(
          'No wallet detected. Install MetaMask (or another injected wallet) and try again.',
        );
      }
      // 'any': the provider must survive the chain switch below. A plain
      // BrowserProvider pins the network it first saw (mainnet, 1) and
      // throws NETWORK_ERROR "network changed: 1 => 11155111" on the first
      // call after the switch — that was the live bug. With 'any' it just
      // follows the wallet to Sepolia instead of throwing.
      const provider = new BrowserProvider(ethereum as Eip1193Provider, 'any');
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== SEPOLIA_CHAIN_ID) {
        try {
          await provider.send('wallet_switchEthereumChain', [
            { chainId: SEPOLIA_CHAIN_ID_HEX },
          ]);
        } catch (e: unknown) {
          // 4902 = chain not added to the wallet yet. Ethers v6 wraps the
          // RPC error, so 4902 is usually nested — nestedRpcCode digs it out.
          if (nestedRpcCode(e) === 4902) {
            await provider.send('wallet_addEthereumChain', [
              SEPOLIA_CHAIN_PARAMS,
            ]);
            // Some wallets do not auto-switch after adding — retry the switch.
            await provider.send('wallet_switchEthereumChain', [
              { chainId: SEPOLIA_CHAIN_ID_HEX },
            ]);
          } else {
            throw e;
          }
        }
      }
      const signer = await provider.getSigner();
      const address = await signer.getAddress();
      contractRef.current = new Contract(
        CONTRACT_ADDRESS,
        CONTRACT_ABI,
        signer,
      ) as unknown as BattleshipContract;
      updateView({ connected: true, address });
      pushLog(
        `Connected ${address.slice(0, 6)}…${address.slice(-4)} on Sepolia`,
      );
    } catch (e) {
      const code = nestedRpcCode(e);
      const msg =
        code === 4001
          ? 'You declined the request in your wallet. Approve adding Sepolia, then tap Connect Wallet again.'
          : code === 4902
            ? 'Your wallet does not have the Sepolia network. Approve adding it, then tap Connect Wallet again.'
            : errMsg(e);
      pushLog(`Connect failed: ${msg}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const newGame = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Creating game...', 10);
    try {
      const contract = requireContract();
      // createGame assigns _nextGameId then increments, so the id is known
      // before the tx — same trick as the smoke test.
      const expectedId = await contract.nextGameId();
      const tx = await contract.createGame();
      pushLog(`createGame tx ${tx.hash}`);
      await tx.wait();
      gameIdRef.current = expectedId;
      updateView({ gameId: Number(expectedId) });
      const s = await waitForState(
        contract,
        expectedId,
        (st) => st.status === STATUS_PLACING,
        'createGame -> PLACING',
      );
      if (s.status !== STATUS_PLACING) {
        throw new Error(`Game did not reach PLACING (status=${s.status})`);
      }
      await refreshState();
      pushLog(`Game #${Number(expectedId)} created — deploy your fleet.`);
    } catch (e) {
      pushLog(`newGame failed: ${errMsg(e)}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  // -- Single-transaction setup: create the game AND deploy both fleets
  //    in ONE createGameAndDeploy call — one wallet popup for setup
  //    instead of three (createGame + deployFleet x2). The player's own
  //    fleet is NOT decrypted here: that needs an EIP-712 signature, and
  //    it must not pop up during setup — see showMyShips().
  const setupGame = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Creating game — one transaction...', 10);
    try {
      const contract = requireContract();
      // createGameAndDeploy assigns _nextGameId then increments, so the id
      // is known before the tx — same trick as the smoke test.
      const expectedId = await contract.nextGameId();
      const tx = await contract.createGameAndDeploy({ value: parseEther(STAKE_ETH) });
      pushLog(`createGameAndDeploy tx ${tx.hash} (stake ${STAKE_ETH} ETH)`);
      await tx.wait();
      gameIdRef.current = expectedId;
      updateView({ gameId: Number(expectedId) });
      const s = await waitForState(
        contract,
        expectedId,
        (st) => st.status === STATUS_ACTIVE,
        'createGameAndDeploy -> ACTIVE',
      );
      if (s.status !== STATUS_ACTIVE) {
        throw new Error(`Game did not reach ACTIVE (status=${s.status})`);
      }
      await refreshState();
      const pool = await contract.housePool().catch(() => null);
      updateView({
        stake: `${STAKE_ETH} ETH`,
        pool: pool === null ? null : `${formatEther(pool)} ETH`,
      });
      pushLog(`Game #${Number(expectedId)} created — both fleets deployed in one transaction. Stake ${STAKE_ETH} ETH placed: win and you get ${WIN_PAYOUT_ETH} back, lose and it goes to the house pool.`);
    } catch (e) {
      pushLog(`setupGame failed: ${errMsg(e)}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const autoDeploy = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Deploying your fleet...', 15);
    try {
      const contract = requireContract();
      const gameId = requireGameId();
      // Placement runs only while PLACING (resume-safe: deployFleet on an
      // ACTIVE game reverts NotPlacing). Per-side try/catch: a side that is
      // already deployed is skipped, not fatal.
      let s = await refreshState();
      if (s && s.status === STATUS_PLACING) {
        for (const isBot of [false, true]) {
          s = await refreshState();
          if (s && s.status === STATUS_ACTIVE) break;
          setBusy(
            isBot ? 'Deploying bot fleet...' : 'Deploying your fleet...',
            isBot ? 35 : 15,
          );
          try {
            const tx = await contract.deployFleet(gameId, isBot);
            pushLog(`deployFleet(${isBot ? 'bot' : 'player'}) tx ${tx.hash}`);
            await tx.wait();
          } catch (e) {
            pushLog(
              `deployFleet(${isBot ? 'bot' : 'player'}) skipped: ${errMsg(e)}`,
            );
          }
        }
      } else if (s) {
        pushLog(`Placement skipped: game already ${statusFromChain(s.status)}`);
      }
      s = await waitForState(
        contract,
        gameId,
        (st) => st.status === STATUS_ACTIVE,
        'fleets -> ACTIVE',
      );
      if (s.status !== STATUS_ACTIVE) {
        throw new Error(`Fleets did not reach ACTIVE (status=${s.status})`);
      }
      await refreshState();
      pushLog('Fleets deployed — battle stations!');
    } catch (e) {
      pushLog(`autoDeploy failed: ${errMsg(e)}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  // -- Show the player's own ships on demand: one EIP-712 signature popup,
  //    ONLY when the player taps "Show my ships". Never runs during setup.
  const showMyShips = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Decrypting your fleet...', 55);
    try {
      const contract = requireContract();
      const gameId = requireGameId();
      const handles = await contract.getOwnCells(gameId);
      const cells = await userDecryptOwnCells(contract, [...handles]);
      updateView({ myShips: cells });
      pushLog(`Your fleet: ${cells.join(', ')}`);
    } catch (e) {
      pushLog(
        `Could not decrypt your fleet (you can still play — ships stay hidden): ${errMsg(e)}`,
      );
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const startGame = useCallback(async (): Promise<void> => {
    // The contract has no start tx — deployment IS the start. No-op when
    // already ACTIVE; otherwise refresh and report where the game stands.
    if (busyRef.current) return;
    const s = await refreshState();
    if (s && s.status === STATUS_ACTIVE) {
      updateView({ status: 'active' });
      pushLog('Battle stations! Pick 3 cells and fire.');
    } else if (s) {
      pushLog(
        `Game is not ACTIVE yet (status ${statusFromChain(s.status)}) — deploy fleets first.`,
      );
    }
  }, []);

  const toggleCell = useCallback((c: number): void => {
    const v = viewRef.current;
    if (v.busy) return;
    if (v.status !== 'active' || v.phase !== PHASE_PLAYER_TURN) return;
    if (v.playerFired.includes(c)) return; // already shot here
    const sel = selectedRef.current;
    if (sel.includes(c)) {
      selectedRef.current = sel.filter((x) => x !== c);
    } else {
      if (sel.length >= 3) return; // salvo is exactly 3 cells
      selectedRef.current = [...sel, c];
    }
    setSelected(selectedRef.current);
  }, []);

  // fireSalvo resolves to the bot's 3 reply targets (for the UI replay),
  // or null when the game ended on the player's salvo (no bot move).
  const fireSalvo = useCallback(async (): Promise<{ botTargets: number[] } | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy('Firing salvo...', 10);
    try {
      const contract = requireContract();
      const gameId = requireGameId();
      const v = viewRef.current;
      if (v.status !== 'active' || v.phase !== PHASE_PLAYER_TURN) {
        throw new Error('It is not your turn.');
      }
      if (selectedRef.current.length !== 3) {
        throw new Error('Select exactly 3 cells to fire.');
      }
      const prevPlayerHits = v.playerHits;
      const prevSunkBot = sunkMaskFromHits(v.playerHitsCells);
      const cells = [...selectedRef.current] as [number, number, number];
      try {
        const tx = await contract.fireSalvo(gameId, cells);
        pushLog(`fireSalvo [${cells.join(', ')}] tx ${tx.hash}`);
        await tx.wait();
      } catch (e) {
        // Stale-phase revert: the tx may have landed anyway — re-read state
        // before giving up (seen live on Sepolia).
        const s = await refreshState();
        if (!s || s.phase !== PHASE_PLAYER_RESOLVING) throw e;
        pushLog('fireSalvo reverted but phase is already RESOLVING — continuing.');
      }
      setBusy('Decrypting hit/miss...', 40);
      await waitForState(
        contract,
        gameId,
        (st) =>
          st.phase === PHASE_PLAYER_RESOLVING || st.status === STATUS_FINISHED,
        'fireSalvo -> PLAYER_RESOLVING',
      );
      const res = await resolveSalvoWithRetry(
        contract,
        gameId,
        'resolveSalvo',
        false,
        // Optimistic UI (v4): paint the hits the moment the bits are
        // decrypted, before the resolve tx confirms. refreshState()
        // below overwrites with chain truth.
        (hits) => {
          const vv = viewRef.current;
          const merge = (arr: number[], add: number[]) => [...new Set([...arr, ...add])];
          const hitCells = cells.filter((_, i) => hits[i]);
          const newPlayerHitsCells = merge(vv.playerHitsCells, hitCells);
          updateView({
            playerFired: merge(vv.playerFired, cells),
            playerHitsCells: newPlayerHitsCells,
            playerHits: newPlayerHitsCells.length,
            sunkBot: sunkMaskFromHits(newPlayerHitsCells),
          });
        },
      );
      // Targeted mode: resolveSalvo already fired the bot in the same tx,
      // so the phase is BOT_RESOLVING, not BOT_TURN. Hunt mode still lands
      // in BOT_TURN and needs the separate botFireSalvo step.
      let s = await waitForState(
        contract,
        gameId,
        (st) =>
          st.phase === PHASE_BOT_TURN ||
          st.phase === PHASE_BOT_RESOLVING ||
          st.status === STATUS_FINISHED,
        'resolveSalvo -> BOT_TURN/BOT_RESOLVING/FINISHED',
      );
      await refreshState();
      selectedRef.current = [];
      setSelected([]);
      const playerHit = res.hits
        ? res.hits.some(Boolean)
        : s.playerHits > prevPlayerHits;
      if (playerHit) {
        pushLog(
          `Hit! ${s.playerHits - prevPlayerHits} ship cell(s) in this salvo (${s.playerHits}/7).`,
        );
        // Announce any ship just sunk, from the local hit history —
        // no onchain sunk check runs during rounds any more.
        const names = newlySunkNames(prevSunkBot, sunkMaskFromHits(viewRef.current.playerHitsCells));
        if (names.length) pushLog(`${names.join(', ')} sunk!`);
      } else {
        pushLog('Salvo missed — all three shots splashed.');
      }
      if (s.status === STATUS_FINISHED) {
        pushLog(s.winnerIsBot ? 'Bot wins. Reveal the boards to see how.' : 'You win!');
        await readStakeResult(contract, gameId);
        return null;
      }
      // Bot moves automatically after the player's salvo resolves. In the
      // merged targeted path the bot already fired inside resolveSalvo —
      // skip straight to resolving its salvo (no botFireSalvo tx).
      const botTargets = await doBotMove(contract, gameId, s.phase === PHASE_BOT_RESOLVING);
      await refreshState();
      return { botTargets };
    } catch (e) {
      // A failed salvo must not leave an optimistic board behind: re-read
      // chain state so the view is the truth again.
      await refreshState().catch(() => undefined);
      pushLog(`fireSalvo failed: ${errMsg(e)}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const reveal = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Revealing boards...', 20);
    try {
      const contract = requireContract();
      const gameId = requireGameId();
      const v = viewRef.current;
      if (v.status !== 'finished') {
        throw new Error('Boards can only be revealed after the game finishes.');
      }
      const tx = await contract.revealBoards(gameId);
      pushLog(`revealBoards tx ${tx.hash}`);
      await tx.wait();
      const revealHandles = await contract.getRevealHandles(gameId);
      let ok = false;
      let lastErr: unknown = null;
      for (let a = 1; a <= 3 && !ok; a++) {
        try {
          const dec = await publicDecryptWithRetry(
            [...revealHandles],
            `confirmReveal attempt=${a}`,
          );
          const tx2 = await contract.confirmReveal(
            gameId,
            dec.handles,
            dec.abiEncodedCleartexts,
            dec.decryptionProof,
          );
          await tx2.wait();
          ok = true;
        } catch (e) {
          lastErr = e;
          pushLog(`confirmReveal retry ${a}: ${errMsg(e)}`);
          if (a < 3) await sleep(10000);
        }
      }
      if (!ok) throw lastErr;
      const [playerCells, botCells] =
        await contract.getRevealedCells(gameId);
      await refreshState();
      updateView({
        revealedMyShips: [...playerCells].map(Number),
        revealedBotShips: [...botCells].map(Number),
        revealed: true,
      });
      pushLog(
        `Boards revealed — your fleet ${[...playerCells].map(Number).join(', ')}, bot fleet ${[...botCells].map(Number).join(', ')}`,
      );
    } catch (e) {
      pushLog(`reveal failed: ${errMsg(e)}`);
      throw e;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const playAgain = useCallback((): void => {
    const { connected, address } = viewRef.current;
    gameIdRef.current = null;
    selectedRef.current = [];
    setSelected([]);
    const fresh: GameView = { ...initialView, connected, address };
    viewRef.current = fresh;
    setView(fresh);
  }, []);

  return {
    view,
    connect,
    newGame,
    setupGame,
    autoDeploy,
    showMyShips,
    startGame,
    toggleCell,
    selected,
    fireSalvo,
    reveal,
    playAgain,
  };
}

// ===========================================================================
// DEMO MODE — useDemoGame
// ---------------------------------------------------------------------------
// Local, no-wallet, no-chain version of the same game, with the EXACT same
// return shape as useGame, so App can switch to it via a
// 'Play Demo (no wallet)' button. Everything here is plaintext and local;
// it NEVER touches the contract, the relayer, or a wallet. Fixed fleets are
// valid by the same zone rules as the contract (ship0 rows 0-1, ship1 rows
// 2-3, ship2 rows 4-5).
// ===========================================================================

const DEMO_MY_FLEET = [0, 1, 2, 13, 14, 26, 32];
const DEMO_BOT_FLEET = [3, 4, 5, 20, 21, 27, 33];
const DEMO_SHIP_SLICES: Array<[number, number]> = [
  [0, 3],
  [3, 5],
  [5, 7],
];

function demoSunkMask(fleet: number[], hitCells: number[]): number {
  let mask = 0;
  DEMO_SHIP_SLICES.forEach(([start, end], i) => {
    if (fleet.slice(start, end).every((c) => hitCells.includes(c))) {
      mask |= 1 << i;
    }
  });
  return mask;
}

export function useDemoGame(): ReturnType<typeof useGame> {
  const [view, setView] = useState<GameView>(initialView);
  const [selected, setSelected] = useState<number[]>([]);
  const viewRef = useRef<GameView>(initialView);
  const selectedRef = useRef<number[]>([]);
  const busyRef = useRef(false);
  const gameIdRef = useRef<number | null>(null);

  const updateView = (patch: Partial<GameView>) => {
    viewRef.current = { ...viewRef.current, ...patch };
    setView(viewRef.current);
  };

  const pushLog = (msg: string) => {
    updateView({ log: [...viewRef.current.log.slice(-99), msg] });
  };

  const setBusy = (busy: string | null, progress = 0) => {
    updateView({ busy, progress });
  };

  const demoBotMove = async (): Promise<number[]> => {
    setBusy('Bot is firing...', 60);
    await sleep(200); // v4: demo flies — no long artificial pause
    const v = viewRef.current;
    // Neighbours of unresolved bot hits first, then random unfired cells.
    const candidates: number[] = [];
    for (const cell of v.botHitsCells) {
      const row = Math.floor(cell / 6);
      const col = cell % 6;
      const nb = [
        row > 0 ? cell - 6 : -1,
        row < 5 ? cell + 6 : -1,
        col > 0 ? cell - 1 : -1,
        col < 5 ? cell + 1 : -1,
      ];
      for (const n of nb) {
        if (n >= 0 && !v.botFired.includes(n) && !candidates.includes(n)) {
          candidates.push(n);
        }
      }
    }
    const pool = [...Array(BOARD_CELLS).keys()].filter(
      (c) => !v.botFired.includes(c) && !candidates.includes(c),
    );
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const targets = [...candidates, ...pool].slice(0, 3);
    const newBotFired = [...v.botFired, ...targets];
    const newBotHitsCells = [
      ...v.botHitsCells,
      ...targets.filter((c) => DEMO_MY_FLEET.includes(c)),
    ];
    const botHits = newBotHitsCells.length;
    const sunkPlayer = demoSunkMask(DEMO_MY_FLEET, newBotHitsCells);
    const finished = botHits >= 7;
    // v4 ZAMA: the bot's win costs the player the 10 ZAMA stake.
    const payout = finished ? '−10 ZAMA' : null;
    updateView({
      botFired: newBotFired,
      botHitsCells: newBotHitsCells,
      botHits,
      sunkPlayer,
      status: finished ? 'finished' : 'active',
      phase: finished ? v.phase : PHASE_PLAYER_TURN,
      winnerIsBot: finished ? true : null,
      payout,
    });
    pushLog(
      `Bot fired at ${targets.join(', ')} — ${targets.filter((c) => DEMO_MY_FLEET.includes(c)).length} hit(s).`,
    );
    if (finished) pushLog('Bot wins — your 10 ZAMA stake goes to the house.');
    return targets;
  };

  const connect = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Connecting wallet...', 50);
    await sleep(100); // v4: demo flies — no long artificial pause
    updateView({ connected: true, address: 'Demo (no wallet)', zamaBalance: loadDemoZama() });
    pushLog('Demo mode — no wallet, no chain. Fleets are local and visible.');
    busyRef.current = false;
    setBusy(null);
  }, []);

  const newGame = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Creating game...', 30);
    await sleep(100); // v4: demo flies — no long artificial pause
    gameIdRef.current = 1;
    updateView({ gameId: 1, status: 'placing', phase: PHASE_PLAYER_TURN });
    pushLog('Demo game #1 created — deploy your fleet.');
    busyRef.current = false;
    setBusy(null);
  }, []);

  const autoDeploy = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Deploying your fleet...', 40);
    await sleep(150); // v4: demo flies — no long artificial pause
    // v4 ZAMA stake: 10 ZAMA per battle, from the saved balance. Out of
    // ZAMA, the balance tops back up to 100 with a note.
    let zama = loadDemoZama();
    if (zama < DEMO_ZAMA_STAKE) {
      zama = DEMO_ZAMA_START;
      pushLog('Out of ZAMA — topped back up to 100.');
    }
    zama -= DEMO_ZAMA_STAKE;
    saveDemoZama(zama);
    updateView({
      myShips: [...DEMO_MY_FLEET],
      status: 'active',
      phase: PHASE_PLAYER_TURN,
      stake: `${DEMO_ZAMA_STAKE} ZAMA`,
      zamaBalance: zama,
    });
    pushLog(`Your fleet: ${DEMO_MY_FLEET.join(', ')}`);
    pushLog(`Staked ${DEMO_ZAMA_STAKE} ZAMA — win and you get ${DEMO_ZAMA_WIN} back. Lose and the 10 is gone.`);
    pushLog('Fleets deployed — battle stations!');
    busyRef.current = false;
    setBusy(null);
  }, []);

  // Demo mirror of the live single-transaction setup: same two local
  // steps, still no wallet, no chain, no popup.
  const setupGame = useCallback(async (): Promise<void> => {
    await newGame();
    await autoDeploy();
  }, [newGame, autoDeploy]);

  // Demo ships are already visible — nothing to decrypt, no popup.
  const showMyShips = useCallback(async (): Promise<void> => {}, []);

  const startGame = useCallback(async (): Promise<void> => {
    if (viewRef.current.status === 'active') {
      pushLog('Battle stations! Pick 3 cells and fire.');
    }
  }, []);

  const toggleCell = useCallback((c: number): void => {
    const v = viewRef.current;
    if (v.busy) return;
    if (v.status !== 'active' || v.phase !== PHASE_PLAYER_TURN) return;
    if (v.playerFired.includes(c)) return;
    const sel = selectedRef.current;
    if (sel.includes(c)) {
      selectedRef.current = sel.filter((x) => x !== c);
    } else {
      if (sel.length >= 3) return;
      selectedRef.current = [...sel, c];
    }
    setSelected(selectedRef.current);
  }, []);

  const fireSalvo = useCallback(async (): Promise<{ botTargets: number[] } | null> => {
    if (busyRef.current) return null;
    busyRef.current = true;
    setBusy('Firing salvo...', 30);
    try {
      const v = viewRef.current;
      if (v.status !== 'active' || v.phase !== PHASE_PLAYER_TURN) {
        throw new Error('It is not your turn.');
      }
      if (selectedRef.current.length !== 3) {
        throw new Error('Select exactly 3 cells to fire.');
      }
      const cells = [...selectedRef.current];
      await sleep(150); // v4: demo flies — no long artificial pause
      setBusy('Decrypting hit/miss...', 70);
      await sleep(100); // v4: demo flies — no long artificial pause
      const newPlayerFired = [...v.playerFired, ...cells];
      const newPlayerHitsCells = [
        ...v.playerHitsCells,
        ...cells.filter((c) => DEMO_BOT_FLEET.includes(c)),
      ];
      const playerHits = newPlayerHitsCells.length;
      const sunkBot = demoSunkMask(DEMO_BOT_FLEET, newPlayerHitsCells);
      const finished = playerHits >= 7;
      selectedRef.current = [];
      setSelected([]);
      updateView({
        playerFired: newPlayerFired,
        playerHitsCells: newPlayerHitsCells,
        playerHits,
        sunkBot,
        status: finished ? 'finished' : 'active',
        phase: finished ? PHASE_PLAYER_TURN : PHASE_BOT_TURN,
        winnerIsBot: finished ? false : null,
      });
      pushLog(
        `You fired at ${cells.join(', ')} — ${cells.filter((c) => DEMO_BOT_FLEET.includes(c)).length} hit(s).`,
      );
      if (finished) {
        // v4 ZAMA: win pays 20 back (stake 10 + reward 10).
        const zama = loadDemoZama() + DEMO_ZAMA_WIN;
        saveDemoZama(zama);
        updateView({ zamaBalance: zama, payout: `+${DEMO_ZAMA_WIN} ZAMA` });
        pushLog(`You win! +${DEMO_ZAMA_WIN} ZAMA.`);
        return null;
      }
      const botTargets = await demoBotMove();
      return { botTargets };
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const reveal = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('Revealing boards...', 40);
    try {
      if (viewRef.current.status !== 'finished') {
        throw new Error('Boards can only be revealed after the game finishes.');
      }
      await sleep(150); // v4: demo flies — no long artificial pause
      updateView({
        revealedMyShips: [...DEMO_MY_FLEET],
        revealedBotShips: [...DEMO_BOT_FLEET],
        revealed: true,
      });
      pushLog('Boards revealed (demo).');
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, []);

  const playAgain = useCallback((): void => {
    // v4: the ZAMA balance survives Play Again — it is the player's
    // demo bankroll, not part of one battle.
    const { connected, address, zamaBalance } = viewRef.current;
    gameIdRef.current = null;
    selectedRef.current = [];
    setSelected([]);
    const fresh: GameView = { ...initialView, connected, address, zamaBalance };
    viewRef.current = fresh;
    setView(fresh);
  }, []);

  return {
    view,
    connect,
    newGame,
    setupGame,
    autoDeploy,
    showMyShips,
    startGame,
    toggleCell,
    selected,
    fireSalvo,
    reveal,
    playAgain,
  };
}
