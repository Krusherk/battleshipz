// Diagnose game 3 state after the failed chunk: read state, staticCall fire(cell 2).
// Run: npx hardhat run scripts/diag-game3.ts --network sepolia
import { ethers, fhevm } from "hardhat";

async function main() {
  await fhevm.initializeCLIApi();
  const [player] = await ethers.getSigners();
  const contract = await ethers.getContractAt(
    "ConfidentialBattleship",
    "0x18F13AEa969c0692d2200B12326a0dB40Af888e7",
    player,
  );
  const gameId = 3n;
  const s = await contract.getPublicState(gameId);
  console.log("status", Number(s.status), "phase", Number(s.phase), "playerHits", Number(s.playerHits), "botHits", Number(s.botHits), "sunkBot", Number(s.sunkBot), "sunkPlayer", Number(s.sunkPlayer), "winnerIsBot", s.winnerIsBot, "revealed", s.revealed);
  console.log("playerFiredMask", s.playerFiredMask.toString(2), "botFiredMask", s.botFiredMask.toString(2));
  // next unfired cell
  let cell = 0;
  while (cell < 100 && (s.playerFiredMask & (1n << BigInt(cell))) !== 0n) cell++;
  console.log("next unfired cell:", cell);
  try {
    await contract.connect(player).fire.staticCall(gameId, cell);
    console.log("fire staticCall: OK");
  } catch (e: any) {
    console.log("fire staticCall reverted:", e?.message?.slice(0, 400));
    const data = e?.data ?? e?.info?.error?.data;
    if (data) {
      try {
        const parsed = contract.interface.parseError(data);
        console.log("parsed custom error:", parsed?.name, parsed?.args);
      } catch {
        console.log("raw error data:", data);
      }
    }
  }
}

main().catch((e) => {
  console.error("diag failed:", e?.message?.slice(0, 500));
  process.exitCode = 1;
});
