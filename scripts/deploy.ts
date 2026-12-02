// Deploy ConfidentialBattleship v3 (single-tx setup + merged targeted bot
// move + local sunk derivation) to Sepolia.
// DO NOT RUN without Jake's approval + a funded Sepolia deployer wallet.
// Uses hre.ethers.deployContract (NOT hardhat-deploy) and .env.sepolia for
// the deployer private key (see hardhat.config.ts).
// Writes the deployment record to deployments/sepolia-v3.json — it does NOT
// touch deployments/sepolia.json (v1) or deployments/sepolia-v2.json.
//   npm run deploy:sepolia
import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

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
  console.log("ConfidentialBattleship v3 deployed to:", address);
  console.log("Next game id:", (await contract.nextGameId()).toString());

  const gasUsed = receipt ? Number(receipt.gasUsed) : null;
  const gasPrice = receipt ? receipt.gasPrice ?? deployTx?.gasPrice ?? null : null;
  const costEth =
    gasUsed !== null && gasPrice !== null ? ethers.formatEther(BigInt(gasUsed) * gasPrice) : null;
  const balanceAfter = await ethers.provider.getBalance(deployer.address);
  const record = {
    contract: "ConfidentialBattleship",
    version: "v3",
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
    etherscan: `https://sepolia.etherscan.io/address/${address}`,
    verified: false,
    verificationNote: "pending: run npx hardhat verify --network sepolia <address>",
  };
  const outPath = path.join(__dirname, "..", "deployments", "sepolia-v3.json");
  fs.writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
  console.log("Deployment record written to deployments/sepolia-v3.json");
  console.log(JSON.stringify(record, null, 2));
  console.log("Verify with: npx hardhat verify --network sepolia", address);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
