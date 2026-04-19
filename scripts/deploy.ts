// scripts/deploy.ts
//
// Deploy PresaleVault to Amoy (Polygon testnet) or BSC testnet.
//
// Usage:
//   npx hardhat run scripts/deploy.ts --network amoy
//   npx hardhat run scripts/deploy.ts --network bscTestnet
//
// After deploy, verify with:
//   npx hardhat verify --network amoy     <vault_addr> <token_addr> <cliff> <vesting>
//   npx hardhat verify --network bscTestnet <vault_addr> <token_addr> <cliff> <vesting>

import { network } from "hardhat";

const { ethers } = await network.connect();

// ── config ────────────────────────────────────────────────────────────────────
const CLIFF_DURATION = 90 * 24 * 3600; // 90 days
const VESTING_DURATION = 365 * 24 * 3600; // 365 days total

// token to sell — if blank, deploys MockERC20 (testnet convenience)
const TOKEN_ADDRESS = process.env.PRESALE_TOKEN_ADDRESS ?? "";

// round params for the initial public round opened right after deploy
const PRICE_PER_TOKEN = ethers.parseEther("0.002");
const HARD_CAP = ethers.parseEther("100");
const MIN_BUY = ethers.parseEther("0.01");
const MAX_BUY = ethers.parseEther("10");
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  const network = (await ethers.provider.getNetwork()).name;
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const [deployer] = await ethers.getSigners();

  console.log(`\nnetwork : ${network} (chainId ${chainId})`);
  console.log(`deployer: ${deployer.address}`);
  console.log(
    `balance : ${ethers.formatEther(
      await ethers.provider.getBalance(deployer.address),
    )}\n`,
  );

  // ── 1. token ───────────────────────────────────────────────────────────────
  let tokenAddress = TOKEN_ADDRESS;

  if (!tokenAddress) {
    console.log(
      "PRESALE_TOKEN_ADDRESS not set — deploying MockERC20 for testnet...",
    );
    const MockToken = await ethers.getContractFactory("MockERC20");
    const mock = await MockToken.deploy(
      "PresaleToken",
      "PST",
      ethers.parseEther("100000000"),
    );
    await mock.waitForDeployment();
    tokenAddress = await mock.getAddress();
    console.log(`MockERC20 deployed: ${tokenAddress}`);
  }

  // ── 2. vault ───────────────────────────────────────────────────────────────
  console.log("deploying PresaleVault...");
  const Vault = await ethers.getContractFactory("PresaleVault");
  const vault = await Vault.deploy(
    tokenAddress,
    CLIFF_DURATION,
    VESTING_DURATION,
  );
  await vault.waitForDeployment();
  const vaultAddress = await vault.getAddress();
  console.log(`PresaleVault deployed: ${vaultAddress}`);

  // ── 3. fund vault ──────────────────────────────────────────────────────────
  const token = await ethers.getContractAt("MockERC20", tokenAddress);
  const seedAmount = ethers.parseEther("10000000");
  const transferTx = await token.transfer(vaultAddress, seedAmount);
  await transferTx.wait();
  console.log(`vault funded with ${ethers.formatEther(seedAmount)} tokens`);

  // ── 4. open initial public round ───────────────────────────────────────────
  const openTx = await vault.openRound(
    3, // Round.PUBLIC
    PRICE_PER_TOKEN,
    HARD_CAP,
    MIN_BUY,
    MAX_BUY,
    ethers.ZeroHash, // no whitelist
  );
  await openTx.wait();
  console.log("public round opened\n");

  // ── summary ────────────────────────────────────────────────────────────────
  console.log("── deployment complete ────────────────────────────────");
  console.log(`vault:   ${vaultAddress}`);
  console.log(`token:   ${tokenAddress}`);
  console.log(`cliff:   ${CLIFF_DURATION}s  (${CLIFF_DURATION / 86400}d)`);
  console.log(`vesting: ${VESTING_DURATION}s (${VESTING_DURATION / 86400}d)`);
  console.log("───────────────────────────────────────────────────────\n");

  // wait a few blocks before verifying so the explorer has indexed the contract
  console.log("waiting 5 blocks before verification...");
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 3000));
  }

  try {
    await run("verify:verify", {
      address: vaultAddress,
      constructorArguments: [tokenAddress, CLIFF_DURATION, VESTING_DURATION],
    });
    console.log("PresaleVault verified ✓");
  } catch (e: any) {
    // "already verified" is fine
    if (e.message?.includes("Already Verified")) {
      console.log("already verified");
    } else {
      console.warn("verification failed (you can retry manually):", e.message);
    }
  }

  console.log("\nverify command (if needed manually):");
  console.log(
    `npx hardhat verify --network ${network} ${vaultAddress} ${tokenAddress} ${CLIFF_DURATION} ${VESTING_DURATION}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
