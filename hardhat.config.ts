import hardhatToolboxMochaEthersPlugin from "@nomicfoundation/hardhat-toolbox-mocha-ethers";
import { configVariable, defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatToolboxMochaEthersPlugin],

  solidity: {
    profiles: {
      default: {
        version: "0.8.28",
      },
      production: {
        version: "0.8.28",
        settings: {
          optimizer: {
            enabled: true,
            runs: 200,
          },
        },
      },
    },
  },

  networks: {
    // ── local simulation ──────────────────────────────────────────────────────
    hardhatMainnet: {
      type: "edr-simulated",
      chainType: "l1",
    },

    // ── Polygon Amoy testnet (replaces Goerli/Mumbai) ─────────────────────────
    amoy: {
      type: "http",
      chainType: "l1",
      url: configVariable("AMOY_RPC_URL"),
      accounts: [configVariable("DEPLOYER_PRIVATE_KEY")],
      // chainId: 80002 — hardhat v3 infers this from the node, no need to set
    },

    // ── BSC testnet ───────────────────────────────────────────────────────────
    bscTestnet: {
      type: "http",
      chainType: "l1",
      url: configVariable("BSC_TESTNET_RPC_URL"),
      accounts: [configVariable("DEPLOYER_PRIVATE_KEY")],
    },
  },

  // ── contract verification (etherscan / polygonscan / bscscan) ─────────────
  // @nomicfoundation/hardhat-verify is bundled in the toolbox
  etherscan: {
    apiKey: {
      polygonAmoy: configVariable("POLYGONSCAN_API_KEY"),
      bscTestnet: configVariable("BSCSCAN_API_KEY"),
    },
    customChains: [
      {
        network: "polygonAmoy",
        chainId: 80002,
        urls: {
          apiURL: "https://api-amoy.polygonscan.com/api",
          browserURL: "https://amoy.polygonscan.com",
        },
      },
      {
        network: "bscTestnet",
        chainId: 97,
        urls: {
          apiURL: "https://api-testnet.bscscan.com/api",
          browserURL: "https://testnet.bscscan.com",
        },
      },
    ],
  },
});
