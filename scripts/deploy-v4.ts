// Deploy ConfidentialBattleship v4 (stake: 0.001 ETH per game, 0.002 win
// payout from the house pool) to Sepolia, then seed the house pool.
// DO NOT RUN without Jake's approval + a funded Sepolia deployer wallet.
// Uses hre.ethers.deployContract (NOT hardhat-deploy) and .env.sepolia for
// the deployer private key (see hardhat.config.ts).
// Writes the deployment record to deployments/sepolia-v4.json — it does NOT
// touch deployments/sepolia-v3.json (v3) or earlier records.
// Pool seeding: 0.02 ETH if the deployer can afford it and still keep
// >= 0.015 ETH for the smoke-test game gas, else 0.01 ETH on the same
// terms, else no seed (warn loudly — a game with an empty pool still
// works, it just pays the stake back with no reward).
//   npm run deploy:sepolia:v4
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const POOL_SEED_PREFERRED = ethers.parseEther("0.02");
const POOL_SEED_FALLBACK = ethers.parseEther("0.01");
const SMOKE_RESERVE = ethers.parseEther("0.015");

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deployer:", deployer.address);
  const balanceBefore = await ethers.provider.getBalance(deployer.address);
  console.log("Balance:", ethers.formatEther(balanceBefore), "ETH");

  const factory = await ethers.getContractFactory("ConfidentialBattleship");
  const contract = await factory.deploy();
  const deployTx = contract.deploymentTransaction();
  console.log("Deploy tx:", deployTx?.hash);
  const receipt = await contract.waitForDeployment().then(() => deployTx?.wait());
  const address = await contract.getAddress();
  console.log("ConfidentialBattleship v4 deployed to:", address);
  console.log("Next game id:", (await contract.nextGameId()).toString());
  console.log("Owner:", await contract.owner());
  console.log("Stake amount:", ethers.formatEther(await contract.STAKE_AMOUNT()), "ETH");
  console.log("House pool before seeding:", ethers.formatEther(await contract.housePool()), "ETH");

  // Seed the house pool (deployer only). Never spend more than the
  // deployer holds, and always keep the smoke-test reserve.
  const balanceAfterDeploy = await ethers.provider.getBalance(deployer.address);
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
  console.log("House pool now:", ethers.formatEther(await contract.housePool()), "ETH");

  const gasUsed = receipt ? Number(receipt.gasUsed) : null;
  const gasPrice = receipt ? receipt.gasPrice ?? deployTx?.gasPrice ?? null : null;
  const costEth =
    gasUsed !== null && gasPrice !== null ? ethers.formatEther(BigInt(gasUsed) * gasPrice) : null;
  const balanceAfter = await ethers.provider.getBalance(deployer.address);
  const record = {
    contract: "ConfidentialBattleship",
    version: "v4",
    network: "sepolia",
    chainId: 11155111,
    address,
    deployTx: deployTx?.hash ?? null,
    deployBlock: receipt ? Number(receipt.blockNumber) : null,
    deployGasUsed: gasUsed,
    deployGasPriceWei: gasPrice !== null ? Number(gasPrice) : null,
    deployCostEth: costEth,
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
    balanceBeforeEth: ethers.formatEther(balanceBefore),
    balanceAfterEth: ethers.formatEther(balanceAfter),
    poolSeedEth,
    poolSeedTx,
    housePoolEth: ethers.formatEther(await contract.housePool()),
    etherscan: `https://sepolia.etherscan.io/address/${address}`,
    verified: false,
    verificationNote: "pending: run npx hardhat verify --network sepolia <address>",
  };
  const outPath = path.join(__dirname, "..", "deployments", "sepolia-v4.json");
  fs.writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
  console.log("Deployment record written to deployments/sepolia-v4.json");
  console.log(JSON.stringify(record, null, 2));
  console.log("Verify with: npx hardhat verify --network sepolia", address);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
