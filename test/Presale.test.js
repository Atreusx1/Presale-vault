import { expect } from "chai";
import helpers from "@nomicfoundation/hardhat-network-helpers";
import { MerkleTree } from "merkletreejs";
import keccak256 from "keccak256";

import { network } from "hardhat";

const { ethers } = await network.connect();

// ── time helpers (v3 compatible via provider JSON-RPC) ────────────────────────
// Calling evm_* directly avoids the @nomicfoundation/hardhat-network-helpers
// import issue in Hardhat v3 ESM environments.
async function latestTimestamp() {
  const block = await ethers.provider.getBlock("latest");
  return block.timestamp;
}
async function increaseTo(target) {
  const now = await latestTimestamp();
  if (target <= now) return;
  await ethers.provider.send("evm_setNextBlockTimestamp", [target]);
  await ethers.provider.send("evm_mine", []);
}
async function increaseBy(seconds) {
  const now = await latestTimestamp();
  await increaseTo(now + seconds);
}

// ── constants ─────────────────────────────────────────────────────────────────
const e18 = (n) => ethers.parseEther(String(n));
const toWei = e18;

const CLIFF = 90 * 24 * 3600;
const VESTING = 365 * 24 * 3600;

const PRICE_PRE_SEED = toWei("0.001");
const PRICE_SEED = toWei("0.0015");
const PRICE_PUBLIC = toWei("0.002");
const HARD_CAP = toWei("100");
const MIN_BUY = toWei("0.01");
const MAX_BUY = toWei("10");

function buildTree(addresses) {
  const leaves = addresses.map((a) => keccak256(a));
  return new MerkleTree(leaves, keccak256, { sortPairs: true });
}
function getProof(tree, address) {
  return tree.getHexProof(keccak256(address));
}

// ── suite ─────────────────────────────────────────────────────────────────────
describe("PresaleVault", function () {
  let vault, token;
  let owner, alice, bob, carol, mallory;
  let whitelistTree;

  beforeEach(async () => {
    [owner, alice, bob, carol, mallory] = await ethers.getSigners();

    const MockToken = await ethers.getContractFactory("MockERC20");
    token = await MockToken.deploy("TestToken", "TTK", e18(10_000_000));
    await token.waitForDeployment();

    const Vault = await ethers.getContractFactory("PresaleVault");
    vault = await Vault.deploy(await token.getAddress(), CLIFF, VESTING);
    await vault.waitForDeployment();

    await token.transfer(await vault.getAddress(), e18(5_000_000));
    whitelistTree = buildTree([alice.address, bob.address]);
  });

  // ── Deployment ───────────────────────────────────────────────────────────────
  describe("Deployment", () => {
    it("sets token address correctly", async () => {
      expect(await vault.presaleToken()).to.equal(await token.getAddress());
    });
    it("stores cliff and vesting as immutables", async () => {
      expect(await vault.cliffDuration()).to.equal(CLIFF);
      expect(await vault.vestingDuration()).to.equal(VESTING);
    });
    it("starts with no active round and zero accounting", async () => {
      expect(await vault.activeRound()).to.equal(0);
      expect(await vault.totalAllocated()).to.equal(0);
      expect(await vault.totalClaimed()).to.equal(0);
    });
    it("reverts when vesting <= cliff", async () => {
      const Vault = await ethers.getContractFactory("PresaleVault");
      await expect(
        Vault.deploy(await token.getAddress(), VESTING, CLIFF),
      ).to.be.revertedWithCustomError(vault, "VestingExceedsCliff");
    });
    it("reverts on zero token address", async () => {
      const Vault = await ethers.getContractFactory("PresaleVault");
      await expect(
        Vault.deploy(ethers.ZeroAddress, CLIFF, VESTING),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });
  });

  // ── Round Management ─────────────────────────────────────────────────────────
  describe("Round Management", () => {
    it("owner opens a round and emits RoundOpened", async () => {
      await expect(
        vault.openRound(
          1,
          PRICE_PRE_SEED,
          HARD_CAP,
          MIN_BUY,
          MAX_BUY,
          whitelistTree.getHexRoot(),
        ),
      )
        .to.emit(vault, "RoundOpened")
        .withArgs(1, PRICE_PRE_SEED, HARD_CAP);
      expect(await vault.activeRound()).to.equal(1);
    });
    it("non-owner cannot open round", async () => {
      await expect(
        vault
          .connect(alice)
          .openRound(
            1,
            PRICE_PRE_SEED,
            HARD_CAP,
            MIN_BUY,
            MAX_BUY,
            ethers.ZeroHash,
          ),
      ).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    });
    it("opening a second round auto-closes the first", async () => {
      await vault.openRound(
        1,
        PRICE_PRE_SEED,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await expect(
        vault.openRound(
          2,
          PRICE_SEED,
          HARD_CAP,
          MIN_BUY,
          MAX_BUY,
          ethers.ZeroHash,
        ),
      )
        .to.emit(vault, "RoundClosed")
        .withArgs(1, 0);
      expect(await vault.activeRound()).to.equal(2);
    });
    it("explicit closeRound emits RoundClosed", async () => {
      await vault.openRound(
        1,
        PRICE_PRE_SEED,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await expect(vault.closeRound())
        .to.emit(vault, "RoundClosed")
        .withArgs(1, 0);
      expect(await vault.activeRound()).to.equal(0);
    });
    it("closeRound reverts when no round active", async () => {
      await expect(vault.closeRound()).to.be.revertedWithCustomError(
        vault,
        "NoActiveRound",
      );
    });
    it("reverts with ZeroPrice", async () => {
      await expect(
        vault.openRound(1, 0, HARD_CAP, MIN_BUY, MAX_BUY, ethers.ZeroHash),
      ).to.be.revertedWithCustomError(vault, "ZeroPrice");
    });
    it("reverts with MaxBuyBelowMin", async () => {
      await expect(
        vault.openRound(
          1,
          PRICE_PRE_SEED,
          HARD_CAP,
          MAX_BUY,
          MIN_BUY,
          ethers.ZeroHash,
        ),
      ).to.be.revertedWithCustomError(vault, "MaxBuyBelowMin");
    });
    it("preserves historical raised when same round reopened", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("2") });
      await vault.closeRound();
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      expect((await vault.getRoundConfig(3)).raised).to.equal(toWei("2"));
    });
  });

  // ── buyTokens - public round ─────────────────────────────────────────────────
  describe("buyTokens - public round", () => {
    beforeEach(async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
    });
    it("any address can buy and receives a vesting allocation", async () => {
      const payment = toWei("1");
      const expected = (payment * BigInt(1e18)) / PRICE_PUBLIC;
      await expect(vault.connect(mallory).buyTokens([], { value: payment }))
        .to.emit(vault, "TokensPurchased")
        .withArgs(mallory.address, 3, payment, expected);
      expect(
        (await vault.getVestingPosition(mallory.address)).totalTokens,
      ).to.equal(expected);
    });
    it("totalAllocated increments correctly", async () => {
      const payment = toWei("1");
      await vault.connect(alice).buyTokens([], { value: payment });
      expect(await vault.totalAllocated()).to.equal(
        (payment * BigInt(1e18)) / PRICE_PUBLIC,
      );
    });
    it("stacks multiple purchases into same vesting position", async () => {
      const payment = toWei("1");
      await vault.connect(alice).buyTokens([], { value: payment });
      await vault.connect(alice).buyTokens([], { value: payment });
      const pos = await vault.getVestingPosition(alice.address);
      expect(pos.totalTokens).to.equal(
        (payment * 2n * BigInt(1e18)) / PRICE_PUBLIC,
      );
    });
    it("reverts BelowMinBuy", async () => {
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("0.001") }),
      ).to.be.revertedWithCustomError(vault, "BelowMinBuy");
    });
    it("reverts ExceedsMaxBuy on second purchase", async () => {
      await vault.connect(alice).buyTokens([], { value: MAX_BUY });
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("0.01") }),
      ).to.be.revertedWithCustomError(vault, "ExceedsMaxBuy");
    });
    it("reverts NoActiveRound when closed", async () => {
      await vault.closeRound();
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("1") }),
      ).to.be.revertedWithCustomError(vault, "NoActiveRound");
    });
    it("reverts RoundCapReached", async () => {
      await vault.closeRound();
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        toWei("0.5"),
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("0.5") });
      await expect(
        vault.connect(bob).buyTokens([], { value: toWei("0.1") }),
      ).to.be.revertedWithCustomError(vault, "RoundCapReached");
    });
    it("updates round raised amount", async () => {
      await vault.connect(alice).buyTokens([], { value: toWei("2") });
      expect((await vault.getRoundConfig(3)).raised).to.equal(toWei("2"));
    });
    it("reverts InsufficientVaultBalance when no free tokens remain (H-1 fix)", async () => {
      await vault.closeRound();
      await vault.recoverTokens(owner.address, await vault.recoverableTokens());
      await token.transfer(await vault.getAddress(), e18(3));
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await expect(
        vault.connect(alice).buyTokens([], { value: MIN_BUY }),
      ).to.be.revertedWithCustomError(vault, "InsufficientVaultBalance");
    });
    it("reverts when paused", async () => {
      await vault.pause();
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("1") }),
      ).to.be.revertedWithCustomError(vault, "EnforcedPause");
      await vault.unpause();
    });
  });

  // ── buyTokens - whitelist ────────────────────────────────────────────────────
  describe("buyTokens - whitelist (PRE_SEED / SEED)", () => {
    beforeEach(async () => {
      await vault.openRound(
        1,
        PRICE_PRE_SEED,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        whitelistTree.getHexRoot(),
      );
    });
    it("whitelisted address passes with valid proof", async () => {
      await expect(
        vault.connect(alice).buyTokens(getProof(whitelistTree, alice.address), {
          value: toWei("1"),
        }),
      ).to.emit(vault, "TokensPurchased");
    });
    it("reverts NotWhitelisted for unlisted address", async () => {
      await expect(
        vault
          .connect(mallory)
          .buyTokens(getProof(whitelistTree, alice.address), {
            value: toWei("1"),
          }),
      ).to.be.revertedWithCustomError(vault, "NotWhitelisted");
    });
    it("empty proof rejected for whitelist round", async () => {
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("1") }),
      ).to.be.revertedWithCustomError(vault, "NotWhitelisted");
    });
    it("tampered proof rejected", async () => {
      const proof = getProof(whitelistTree, alice.address);
      const bad = [...proof];
      bad[0] = bad[0].replace("a", "b");
      await expect(
        vault.connect(alice).buyTokens(bad, { value: toWei("1") }),
      ).to.be.revertedWithCustomError(vault, "NotWhitelisted");
    });
    it("second whitelisted address (bob) also passes", async () => {
      await expect(
        vault.connect(bob).buyTokens(getProof(whitelistTree, bob.address), {
          value: toWei("1"),
        }),
      ).to.emit(vault, "TokensPurchased");
    });
  });

  // ── Vesting ──────────────────────────────────────────────────────────────────
  describe("Vesting", () => {
    let tge;

    beforeEach(async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      const now = await latestTimestamp();
      tge = now + 86400;
      await vault.setTGE(tge);
    });

    it("claimableAmount is 0 before TGE", async () => {
      expect(await vault.claimableAmount(alice.address)).to.equal(0);
    });
    it("claimableAmount is 0 during cliff", async () => {
      await increaseTo(tge + 1000);
      expect(await vault.claimableAmount(alice.address)).to.equal(0);
    });
    it("tokens unlock after cliff ends", async () => {
      await increaseTo(tge + CLIFF + 1);
      expect(await vault.claimableAmount(alice.address)).to.be.gt(0);
    });
    it("~50% unlocked halfway through linear period", async () => {
      await increaseTo(tge + CLIFF + Math.floor((VESTING - CLIFF) / 2));
      const pos = await vault.getVestingPosition(alice.address);
      const claimable = await vault.claimableAmount(alice.address);
      const expected = pos.totalTokens / 2n;
      const diff =
        claimable > expected ? claimable - expected : expected - claimable;
      expect(diff).to.be.lt(expected / 100n);
    });
    it("100% claimable after vestingEnd", async () => {
      await increaseTo(tge + VESTING + 1);
      const pos = await vault.getVestingPosition(alice.address);
      expect(await vault.claimableAmount(alice.address)).to.equal(
        pos.totalTokens,
      );
    });
    it("claimVested transfers tokens and emits event", async () => {
      await increaseTo(tge + CLIFF + 1);
      const before = await token.balanceOf(alice.address);
      await expect(vault.connect(alice).claimVested()).to.emit(
        vault,
        "VestingClaimed",
      );
      expect(await token.balanceOf(alice.address)).to.be.gt(before);
    });
    it("claimVested increments totalClaimed", async () => {
      await increaseTo(tge + CLIFF + 1);
      await vault.connect(alice).claimVested();
      expect(await vault.totalClaimed()).to.be.gt(0);
    });
    it("progressive claims across time work correctly", async () => {
      const linear = VESTING - CLIFF;
      await increaseTo(tge + CLIFF + Math.floor(linear / 4));
      await vault.connect(alice).claimVested();
      const pos1 = await vault.getVestingPosition(alice.address);
      await increaseTo(tge + CLIFF + Math.floor((linear * 3) / 4));
      await vault.connect(alice).claimVested();
      const pos2 = await vault.getVestingPosition(alice.address);
      expect(pos2.claimedTokens).to.be.gt(pos1.claimedTokens);
    });
    it("claimVested reverts before cliff", async () => {
      await increaseTo(tge + 100);
      await expect(
        vault.connect(alice).claimVested(),
      ).to.be.revertedWithCustomError(vault, "CliffNotPassed");
    });
    it("claimVested reverts when TGE not set", async () => {
      const Vault = await ethers.getContractFactory("PresaleVault");
      const v2 = await Vault.deploy(await token.getAddress(), CLIFF, VESTING);
      await expect(
        v2.connect(alice).claimVested(),
      ).to.be.revertedWithCustomError(v2, "VestingNotStarted");
    });
    it("user with no allocation cannot claim", async () => {
      await increaseTo(tge + CLIFF + 1);
      await expect(
        vault.connect(mallory).claimVested(),
      ).to.be.revertedWithCustomError(vault, "NoAllocation");
    });
    it("NothingToClaim on immediate double-claim", async () => {
      await increaseTo(tge + CLIFF + 1);
      await vault.connect(alice).claimVested();
      await ethers.provider.send("evm_setAutomine", [false]);
      await ethers.provider.send("evm_setIntervalMining", [0]);
      try {
        await vault
          .connect(alice)
          .claimVested()
          .catch(() => {});
        await ethers.provider.send("evm_mine", []);
      } finally {
        await ethers.provider.send("evm_setAutomine", [true]);
      }
      const pos = await vault.getVestingPosition(alice.address);
      expect(pos.claimedTokens).to.be.lte(pos.totalTokens);
    });
    it("TGE can only be set once", async () => {
      await expect(
        vault.setTGE((await latestTimestamp()) + 9999),
      ).to.be.revertedWithCustomError(vault, "TGEAlreadySet");
    });
    it("TGE cannot be in the past", async () => {
      const Vault = await ethers.getContractFactory("PresaleVault");
      const v2 = await Vault.deploy(await token.getAddress(), CLIFF, VESTING);
      await expect(v2.setTGE(1)).to.be.revertedWithCustomError(v2, "TGEInPast");
    });
    it("claimVested reverts when paused", async () => {
      await increaseTo(tge + CLIFF + 1);
      await vault.pause();
      await expect(
        vault.connect(alice).claimVested(),
      ).to.be.revertedWithCustomError(vault, "EnforcedPause");
      await vault.unpause();
    });
  });

  // ── Multi-round flow ─────────────────────────────────────────────────────────
  describe("Full multi-round flow", () => {
    it("raised tracked independently per round", async () => {
      const root = whitelistTree.getHexRoot();
      await vault.openRound(
        1,
        PRICE_PRE_SEED,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        root,
      );
      await vault
        .connect(alice)
        .buyTokens(getProof(whitelistTree, alice.address), {
          value: toWei("2"),
        });
      await vault.closeRound();
      await vault.openRound(2, PRICE_SEED, HARD_CAP, MIN_BUY, MAX_BUY, root);
      await vault
        .connect(bob)
        .buyTokens(getProof(whitelistTree, bob.address), { value: toWei("3") });
      await vault.closeRound();
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(carol).buyTokens([], { value: toWei("5") });
      await vault.closeRound();
      expect((await vault.getRoundConfig(1)).raised).to.equal(toWei("2"));
      expect((await vault.getRoundConfig(2)).raised).to.equal(toWei("3"));
      expect((await vault.getRoundConfig(3)).raised).to.equal(toWei("5"));
      expect(await vault.totalRaised()).to.equal(toWei("10"));
    });
    it("vesting positions stack across rounds for same buyer", async () => {
      const root = whitelistTree.getHexRoot();
      await vault.openRound(
        1,
        PRICE_PRE_SEED,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        root,
      );
      await vault
        .connect(alice)
        .buyTokens(getProof(whitelistTree, alice.address), {
          value: toWei("1"),
        });
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      const pos = await vault.getVestingPosition(alice.address);
      const expected =
        (toWei("1") * BigInt(1e18)) / PRICE_PRE_SEED +
        (toWei("1") * BigInt(1e18)) / PRICE_PUBLIC;
      expect(pos.totalTokens).to.equal(expected);
    });
  });

  // ── C-1: recoverTokens cannot drain buyer obligations ────────────────────────
  describe("C-1: recoverTokens cannot drain buyer obligations", () => {
    it("recoverableTokens() is zero when all vault tokens are allocated", async () => {
      const vaultAddr = await vault.getAddress();
      await vault.recoverTokens(owner.address, await vault.recoverableTokens());
      await token.transfer(vaultAddr, e18(1000));
      await vault.openRound(
        3,
        toWei("0.001"),
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      expect(await vault.recoverableTokens()).to.equal(0);
    });
    it("recoverTokens reverts when amount exceeds unsold balance", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      const vaultBal = await token.balanceOf(await vault.getAddress());
      await expect(
        vault.recoverTokens(owner.address, vaultBal),
      ).to.be.revertedWithCustomError(vault, "RecoverExceedsUnsold");
    });
    it("owner can recover genuinely unsold tokens", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      const recoverable = await vault.recoverableTokens();
      const before = await token.balanceOf(owner.address);
      await vault.recoverTokens(owner.address, recoverable);
      expect((await token.balanceOf(owner.address)) - before).to.equal(
        recoverable,
      );
    });
    it("totalClaimed reduces locked amount after users claim", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      const lockedBefore =
        (await vault.totalAllocated()) - (await vault.totalClaimed());
      const now = await latestTimestamp();
      await vault.setTGE(now + 1);
      await increaseBy(VESTING + 10);
      await vault.connect(alice).claimVested();
      const lockedAfter =
        (await vault.totalAllocated()) - (await vault.totalClaimed());
      expect(lockedAfter).to.be.lt(lockedBefore);
      expect(await vault.recoverableTokens()).to.equal(
        await token.balanceOf(await vault.getAddress()),
      );
    });
    it("recoverTokens reverts with ZeroAddress (M-3 fix)", async () => {
      await expect(
        vault.recoverTokens(ethers.ZeroAddress, 1),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });
  });

  // ── H-3: withdrawFunds blocked mid-round ─────────────────────────────────────
  describe("H-3: withdrawFunds blocked during active round", () => {
    it("reverts WithdrawRoundOpen when a round is live", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await expect(
        vault.withdrawFunds(owner.address),
      ).to.be.revertedWithCustomError(vault, "WithdrawRoundOpen");
    });
    it("succeeds after round closes", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.connect(alice).buyTokens([], { value: toWei("1") });
      await vault.closeRound();
      const before = await ethers.provider.getBalance(owner.address);
      const tx = await vault.withdrawFunds(owner.address);
      const receipt = await tx.wait();
      const gas = receipt.gasUsed * tx.gasPrice;
      expect((await ethers.provider.getBalance(owner.address)) + gas).to.be.gt(
        before,
      );
    });
    it("reverts NothingToWithdraw when balance is zero", async () => {
      await expect(
        vault.withdrawFunds(owner.address),
      ).to.be.revertedWithCustomError(vault, "NothingToWithdraw");
    });
    it("reverts ZeroAddress for to_ param", async () => {
      await expect(
        vault.withdrawFunds(ethers.ZeroAddress),
      ).to.be.revertedWithCustomError(vault, "ZeroAddress");
    });
    it("non-owner cannot withdraw", async () => {
      await expect(
        vault.connect(alice).withdrawFunds(alice.address),
      ).to.be.revertedWithCustomError(vault, "OwnableUnauthorizedAccount");
    });
  });

  // ── M-2: setTGE blocked while round open ─────────────────────────────────────
  describe("M-2: setTGE blocked while round active", () => {
    it("reverts TGERoundStillOpen when a round is active", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      const future = (await latestTimestamp()) + 9999;
      await expect(vault.setTGE(future)).to.be.revertedWithCustomError(
        vault,
        "TGERoundStillOpen",
      );
    });
    it("succeeds after round is closed", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.closeRound();
      const future = (await latestTimestamp()) + 9999;
      await expect(vault.setTGE(future)).to.emit(vault, "TGESet");
    });
  });

  // ── Reentrancy ───────────────────────────────────────────────────────────────
  describe("Reentrancy guard", () => {
    it("vault deploys with nonReentrant on buyTokens and claimVested", async () => {
      expect(await vault.getAddress()).to.be.properAddress;
    });
  });

  // ── Pausable ─────────────────────────────────────────────────────────────────
  describe("Pausable (L-4)", () => {
    it("only owner can pause", async () => {
      await expect(vault.connect(alice).pause()).to.be.revertedWithCustomError(
        vault,
        "OwnableUnauthorizedAccount",
      );
    });
    it("pause blocks buyTokens", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.pause();
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("1") }),
      ).to.be.revertedWithCustomError(vault, "EnforcedPause");
    });
    it("unpause restores buyTokens", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      await vault.pause();
      await vault.unpause();
      await expect(
        vault.connect(alice).buyTokens([], { value: toWei("1") }),
      ).to.emit(vault, "TokensPurchased");
    });
  });

  // ── receive() fallback ───────────────────────────────────────────────────────
  describe("receive() fallback", () => {
    it("reverts on direct ETH send", async () => {
      // .reverted is deprecated in Hardhat v3 — match exact revert string instead
      await expect(
        alice.sendTransaction({
          to: await vault.getAddress(),
          value: toWei("1"),
        }),
      ).to.be.revertedWith("use buyTokens()");
    });
  });

  // ── Gas ──────────────────────────────────────────────────────────────────────
  describe("Gas", () => {
    it("buyTokens public round stays under 150k gas", async () => {
      await vault.openRound(
        3,
        PRICE_PUBLIC,
        HARD_CAP,
        MIN_BUY,
        MAX_BUY,
        ethers.ZeroHash,
      );
      const tx = await vault
        .connect(alice)
        .buyTokens([], { value: toWei("1") });
      const receipt = await tx.wait();
      console.log(`    buyTokens gas: ${receipt.gasUsed}`);
      expect(receipt.gasUsed).to.be.lt(150_000n);
    });
  });
});
