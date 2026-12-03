import type { Eip1193Provider } from 'ethers';
import type { ContractRunner, Signer } from 'ethers';
import {
  SepoliaConfig,
  createInstance,
  initSDK,
} from '@zama-fhe/relayer-sdk/web';
import type { ClearValues, FhevmInstance } from '@zama-fhe/relayer-sdk/web';
import { CONTRACT_ADDRESS } from './abi';

// Relayer SDK helpers (relayer-sdk 0.4.1, browser build '@zama-fhe/relayer-sdk/web').
//
// Verified against node_modules/@zama-fhe/relayer-sdk/lib/web.d.ts:
//   - SepoliaConfig: Omit<FhevmInstanceConfig, 'network'> — spread it and add
//     `network: window.ethereum` (an Eip1193Provider).
//   - createInstance(config): Promise<FhevmInstance>.
//   - initSDK(): loads the TFHE/TKMS wasm modules (+ thread pool when the
//     browser supports it). Must run before createInstance / generateKeypair.
//   - instance.publicDecrypt(handles): Promise<PublicDecryptResults>
//     { clearValues, abiEncodedClearValues, decryptionProof }.
//   - instance.generateKeypair(): { publicKey, privateKey } — hex WITHOUT
//     the 0x prefix (BytesHexNo0x); pass the strings through as-is.
//   - instance.createEIP712(publicKey, contractAddresses, startTimestamp,
//     durationDays): { domain, types, message, primaryType }.
//   - instance.userDecrypt(pairs, privateKey, publicKey, signature,
//     contractAddresses, userAddress, startTimestamp, durationDays)
//     => UserDecryptResults (ClearValues: handle -> bigint | boolean).
// The one thing NOT verified here is a live browser run (no build/run in
// this task); the EIP-712 signing shape follows the SDK's own types and the
// Zama 0.4 browser flow (sign only the primary type with ethers
// signer.signTypedData).

// Minimal structural type for the game contract: only what this module
// needs. (ethers v6's `Contract` type does not declare the game's methods,
// so game.ts passes its typed contract wrapper, which satisfies this.)
export interface FheContract {
  runner: ContractRunner | null;
  getPublicState(gameId: bigint): Promise<unknown[]>;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// Lazy singleton FHEVM instance
// ---------------------------------------------------------------------------
let instancePromise: Promise<FhevmInstance> | null = null;

export function getFheInstance(): Promise<FhevmInstance> {
  if (!instancePromise) {
    instancePromise = (async () => {
      const ethereum = (window as unknown as { ethereum?: unknown }).ethereum;
      if (!ethereum) {
        throw new Error('No wallet provider found (window.ethereum is missing).');
      }
      await initSDK();
      return createInstance({
        ...SepoliaConfig,
        network: ethereum as Eip1193Provider,
      });
    })();
    // Let a failed init be retried on the next call instead of caching the rejection.
    instancePromise.catch(() => {
      instancePromise = null;
    });
  }
  return instancePromise;
}

// ---------------------------------------------------------------------------
// Public decrypt with retry
// ---------------------------------------------------------------------------
export interface PublicDecryptResult {
  handles: string[];
  abiEncodedCleartexts: string;
  decryptionProof: string;
  clearValues: ClearValues;
}

/**
 * Public-decrypt handles via the relayer, retrying with backoff.
 *
 * Lesson from the live Sepolia smoke test (scripts/smoke-sepolia-v2.ts): a
 * mined receipt does NOT mean a handle is publicly decryptable yet — the
 * relayer lags a few blocks and answers "not allowed for public decryption"
 * for a while. Never fail on attempt 1. Live latency: avg 5.1s, max 19.5s.
 */
export async function publicDecryptWithRetry(
  handles: string[],
  label: string,
  maxAttempts = 8,
): Promise<PublicDecryptResult> {
  const instance = await getFheInstance();
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await instance.publicDecrypt(handles);
      return {
        handles,
        abiEncodedCleartexts: res.abiEncodedClearValues,
        decryptionProof: res.decryptionProof,
        clearValues: res.clearValues,
      };
    } catch (e) {
      lastErr = e;
      // eslint-disable-next-line no-console
      console.warn(`[fhe] publicDecrypt retry ${label} attempt=${attempt}`, e);
      // Tight backoff (v4): 3s, 6s, 9s, then 12s cap. The relayer lag is
      // usually 5-20s, so the old 5s/10s/15s steps wasted most of a round
      // waiting between attempts that would already have succeeded.
      if (attempt < maxAttempts) await sleep(Math.min(3000 * attempt, 12000));
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// User decrypt (player's own fleet cells only)
// ---------------------------------------------------------------------------
/**
 * User-decrypt the player's own fleet handles (euint8 cell indices).
 *
 * Flow (SDK 0.4.1 web): generateKeypair() -> createEIP712(...) -> the user
 * signs the UserDecryptRequestVerification typed data with their wallet ->
 * instance.userDecrypt(...). The contract only ever `FHE.allow`s the
 * player's own cells to the player, so nobody else can run this on them.
 * Returns the 7 cell indices as numbers, in handle order.
 */
export async function userDecryptOwnCells(
  contract: FheContract,
  handles: string[],
): Promise<number[]> {
  const signer = contract.runner as unknown as Signer | null;
  if (
    !signer ||
    typeof signer.getAddress !== 'function' ||
    typeof signer.signTypedData !== 'function'
  ) {
    throw new Error('Contract is not connected to a signer — connect a wallet first.');
  }
  const instance = await getFheInstance();
  const userAddress = await signer.getAddress();
  const keypair = instance.generateKeypair();
  const startTimestamp = Math.floor(Date.now() / 1000);
  const durationDays = 1;
  const eip712 = instance.createEIP712(
    keypair.publicKey,
    [CONTRACT_ADDRESS],
    startTimestamp,
    durationDays,
  );
  // Sign ONLY the primary type: ethers adds the EIP712Domain itself, so the
  // EIP712Domain entry in eip712.types must not be passed through.
  const signature = await signer.signTypedData(
    eip712.domain,
    {
      UserDecryptRequestVerification: [
        ...eip712.types.UserDecryptRequestVerification,
      ],
    },
    eip712.message,
  );
  const results = await instance.userDecrypt(
    handles.map((handle) => ({ handle, contractAddress: CONTRACT_ADDRESS })),
    keypair.privateKey,
    keypair.publicKey,
    signature,
    [CONTRACT_ADDRESS],
    userAddress,
    startTimestamp,
    durationDays,
  );
  return handles.map((h) => Number(results[h as `0x${string}`] as bigint));
}

// ---------------------------------------------------------------------------
// On-chain public state + stale-RPC-tolerant polling
// ---------------------------------------------------------------------------
export interface PublicState {
  status: number;
  phase: number;
  player: string;
  playerHits: number;
  botHits: number;
  sunkBot: number;
  sunkPlayer: number;
  winnerIsBot: boolean;
  revealed: boolean;
  playerFiredMask: bigint;
  botFiredMask: bigint;
  playerHitMask: bigint;
  botHitMask: bigint;
}

/** Read getPublicState and map the tuple to named fields. */
export async function readPublicState(
  contract: FheContract,
  gameId: bigint,
): Promise<PublicState> {
  const s = await contract.getPublicState(gameId);
  return {
    status: Number(s[0]),
    phase: Number(s[1]),
    player: s[2] as string,
    playerHits: Number(s[3]),
    botHits: Number(s[4]),
    sunkBot: Number(s[5]),
    sunkPlayer: Number(s[6]),
    winnerIsBot: Boolean(s[7]),
    revealed: Boolean(s[8]),
    playerFiredMask: BigInt(s[9] as bigint),
    botFiredMask: BigInt(s[10] as bigint),
    playerHitMask: BigInt(s[11] as bigint),
    botHitMask: BigInt(s[12] as bigint),
  };
}

/**
 * Poll getPublicState every 1s until `ok(state)` is true (or timeout).
 *
 * The public Sepolia RPC is load-balanced: a view call can hit a node a few
 * blocks behind and return the PRE-tx status/phase. Never trust the first
 * read after a tx. On timeout the last-seen state is returned (not thrown)
 * so the caller can decide — the smoke test logs a timeout the same way.
 */
export async function waitForState(
  contract: FheContract,
  gameId: bigint,
  ok: (s: PublicState) => boolean,
  label = 'waitForState',
  timeoutMs = 120_000,
): Promise<PublicState> {
  const t0 = Date.now();
  let s = await readPublicState(contract, gameId);
  while (!ok(s)) {
    if (Date.now() - t0 > timeoutMs) {
      // eslint-disable-next-line no-console
      console.warn(`[fhe] waitForState timeout: ${label}`, {
        status: s.status,
        phase: s.phase,
      });
      return s;
    }
    await sleep(750); // poll every 750ms so a confirmed tx is noticed sooner
    s = await readPublicState(contract, gameId);
  }
  return s;
}
