import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-chai-matchers";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-verify";
import "@typechain/hardhat";
import "hardhat-gas-reporter";
import type { HardhatUserConfig } from "hardhat/config";
import { vars } from "hardhat/config";
import "solidity-coverage";

import "./tasks/accounts";
import * as fs from "fs";
import * as path from "path";

// Run 'npx hardhat vars setup' to see the list of variables that need to be set

const MNEMONIC: string = vars.get("MNEMONIC", "test test test test test test test test test test test junk");
const INFURA_API_KEY: string = vars.get("INFURA_API_KEY", "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz");

// Sepolia deployer: private key ONLY in .env.sepolia (0600, gitignored, never logged).
// The original deploy script expected a MNEMONIC + INFURA key that were never
// set; the funded deployer wallet (0x133aa08b90246344227cF0ba546beb471A406A8e)
// is private-key only, so Sepolia uses that key and a public RPC instead.
function readSepoliaPrivateKey(): string | undefined {
  try {
    const p = path.join(__dirname, ".env.sepolia");
    const text = fs.readFileSync(p, "utf8");
    const m = text.match(/^SEPOLIA_PRIVATE_KEY=([0-9a-fA-Fx]+)\s*$/m);
    return m ? m[1] : undefined;
  } catch {
    return undefined;
  }
}
const SEPOLIA_PRIVATE_KEY = readSepoliaPrivateKey();
const SEPOLIA_RPC_URL =
  INFURA_API_KEY === "zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"
    ? "https://ethereum-sepolia-rpc.publicnode.com"
    : `https://sepolia.infura.io/v3/${INFURA_API_KEY}`;

const config: HardhatUserConfig = {
  defaultNetwork: "hardhat",
  namedAccounts: {
    deployer: 0,
  },
  etherscan: {
    // Single key (Etherscan API V2) - per-network keys use the deprecated V1 endpoint.
    apiKey: process.env.ETHERSCAN_API_KEY || vars.get("ETHERSCAN_API_KEY", ""),
  },
  gasReporter: {
    currency: "USD",
    enabled: process.env.REPORT_GAS ? true : false,
    excludeContracts: [],
  },
  networks: {
    hardhat: {
      accounts: {
        mnemonic: MNEMONIC,
      },
      chainId: 31337,
    },
    anvil: {
      accounts: {
        mnemonic: MNEMONIC,
        path: "m/44'/60'/0'/0/",
        count: 10,
      },
      chainId: 31337,
      url: "http://localhost:8545",
    },
    sepolia: {
      accounts: SEPOLIA_PRIVATE_KEY ? [SEPOLIA_PRIVATE_KEY] : { mnemonic: MNEMONIC, path: "m/44'/60'/0'/0/", count: 10 },
      chainId: 11155111,
      url: SEPOLIA_RPC_URL,
    },
  },
  paths: {
    artifacts: "./artifacts",
    cache: "./cache",
    sources: "./contracts",
    tests: "./test",
  },
  solidity: {
    version: "0.8.27",
    settings: {
      metadata: {
        // Not including the metadata hash
        // https://github.com/paulrberg/hardhat-template/issues/31
        bytecodeHash: "none",
      },
      // Disable the optimizer when debugging
      // https://hardhat.org/hardhat-network/#solidity-optimizer-support
      optimizer: {
        enabled: true,
        runs: 800,
      },
      viaIR: true,
      evmVersion: "cancun",
    },
  },
  typechain: {
    outDir: "types",
    target: "ethers-v6",
  },
};

export default config;
