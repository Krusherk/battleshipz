// Finish the v4 deploy after the deploy script died on a transient RPC
// hiccup (one view call returned empty data). The contract IS deployed;
// this only seeds the pool and writes the deployment record. Run once:
//   npx hardhat run scripts/finish-deploy-v4.ts --network sepolia
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const ADDRESS = "0x544926D5BA4106Ed34BD580f5E49AeE8DbFc5840";
const DEPLOY_TX = "0x83343f81d3809da446335c3ed868a959ce0dfb1f12e9ee99e01b8666c89da066";
const BALANCE_BEFORE = "0.04549783553022884";
const POOL_SEED_PREFERRED = ethers.parseEther("0.02");
const POOL_SEED_FALLBACK = ethers.parseEther("0.01");
const SMOKE_RESERVE = ethers.parseEther("0.015");

async function retry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown = null;
  for (let a = 1; a <= 5; a++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      console.log(`${label} attempt ${a} failed, retrying...`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  throw lastErr;
}

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deployer:", deployer.address);
  const contract = await ethers.getContractAt("ConfidentialBattleship", ADDRESS);
  const owner = await retry("owner", () => contract.owner());
  const stake = await retry("STAKE_AMOUNT", () => contract.STAKE_AMOUNT());
  console.log("Owner:", owner, "| Stake:", ethers.formatEther(stake), "ETH");
  console.log("House pool before seeding:", ethers.formatEther(await retry("housePool", () => contract.housePool())), "ETH");

  const receipt = await retry("deployReceipt", () => ethers.provider.getTransactionReceipt(DEPLOY_TX));
  if (!receipt) throw new Error("deploy tx receipt not found");
  console.log("Deploy block:", receipt.blockNumber, "gas:", receipt.gasUsed.toString());

  const balanceAfterDeploy = await ethers.provider.getBalance(deployer.address);
  console.log("Balance now:", ethers.formatEther(balanceAfterDeploy), "ETH");
  let poolSeedEth = "0";
  let poolSeedTx: string | null = null;
  const seed = balanceAfterDeploy - SMOKE_RESERVE >= POOL_SEED_PREFERRED
    ? POOL_SEED_PREFERRED
    : balanceAfterDeploy - SMOKE_RESERVE >= POOL_SEED_FALLBACK
      ? POOL_SEED_FALLBACK
      : 0n;
  if (seed > 0n) {
    const fundTx = await contract.fundPool({ value: seed });
    console.log("fundPool tx:", fundTx.hash);
    await fundTx.wait();
    poolSeedEth = ethers.formatEther(seed);
    poolSeedTx = fundTx.hash;
    console.log("House pool seeded with", poolSeedEth, "ETH");
  } else {
    console.log("WARNING: pool NOT seeded — deployer balance too low to keep the smoke reserve.");
  }
  const housePoolEth = ethers.formatEther(await retry("housePoolAfter", () => contract.housePool()));
  console.log("House pool now:", housePoolEth, "ETH");

  const gasUsed = Number(receipt.gasUsed);
  const gasPrice = receipt.gasPrice ?? null;
  const costEth = gasPrice !== null ? ethers.formatEther(BigInt(gasUsed) * gasPrice) : null;
  const balanceAfter = await ethers.provider.getBalance(deployer.address);
  const record = {
    contract: "ConfidentialBattleship",
    version: "v4",
    network: "sepolia",
    chainId: 11155111,
    address: ADDRESS,
    deployTx: DEPLOY_TX,
    deployBlock: Number(receipt.blockNumber),
    deployGasUsed: gasUsed,
    deployGasPriceWei: gasPrice !== null ? Number(gasPrice) : null,
    deployCostEth: costEth,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    balanceBeforeEth: BALANCE_BEFORE,
    balanceAfterEth: ethers.formatEther(balanceAfter),
    poolSeedEth,
    poolSeedTx,
    housePoolEth,
    etherscan: `https://sepolia.etherscan.io/address/${ADDRESS}`,
    verified: false,
    verificationNote: "pending: run npx hardhat verify --network sepolia <address>",
  };
  const outPath = path.join(__dirname, "..", "deployments", "sepolia-v4.json");
  fs.writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
  console.log("Deployment record written to deployments/sepolia-v4.json");
  console.log(JSON.stringify(record, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
