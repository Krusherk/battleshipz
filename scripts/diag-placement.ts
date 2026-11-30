// Diagnose the failed resolvePlacement on live game 1 (bot fleet).
// Read-only first, then staticCall resolvePlacement to get the revert reason.
// Run: npx hardhat run scripts/diag-placement.ts --network sepolia
import { ethers, fhevm } from "hardhat";

async function main() {
  await fhevm.initializeCLIApi();
  const [player] = await ethers.getSigners();
  const contract = await ethers.getContractAt(
    "ConfidentialBattleship",
    "0x18F13AEa969c0692d2200B12326a0dB40Af888e7",
    player,
  );
  const gameId = 1n;
  const state = await contract.getPublicState(gameId);
  console.log("state status", Number(state.status), "phase", Number(state.phase), "player", state.player);
  const handle = await contract.getPendingValidHandle(gameId, true);
  console.log("pending bot valid handle:", handle);
  const t0 = Date.now();
  const res = await fhevm.publicDecrypt([handle]);
  console.log("publicDecrypt ms:", Date.now() - t0, "clearValues:", JSON.stringify(res.clearValues, (k, v) => (typeof v === "bigint" ? v.toString() : v)));
  console.log("abiEncodedClearValues:", res.abiEncodedClearValues);
  console.log("decryptionProof len:", res.decryptionProof.length);
  try {
    await contract.resolvePlacement.staticCall(gameId, true, [handle], res.abiEncodedClearValues, res.decryptionProof);
    console.log("staticCall: OK (would succeed)");
  } catch (e: any) {
    console.log("staticCall reverted. error:", e?.message?.slice(0, 500));
    console.log("error data:", e?.data ?? e?.info?.error?.data ?? null);
    // Try to decode custom error from interface
    try {
      const data = e?.data ?? e?.info?.error?.data;
      if (data) {
        const parsed = contract.interface.parseError(data);
        console.log("parsed custom error:", parsed?.name, parsed?.args);
      }
    } catch (pe) {
      console.log("could not parse error data:", String(pe).slice(0, 200));
    }
  }
}

main().catch((e) => {
  console.error("diag failed:", e?.message?.slice(0, 500));
  process.exitCode = 1;
});
