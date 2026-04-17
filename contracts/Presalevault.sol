// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title PresaleVault
 * @author team
 * @notice Multi-round token presale with linear vesting and optional whitelist gating.
 *         Deploys identically on Ethereum and BSC — no chain-specific logic needed.
 *
 * Architecture:
 *  - Three rounds: PRE_SEED, SEED, PUBLIC. One active at a time.
 *  - Buyers accumulate a VestingPosition. Purchases across rounds stack.
 *  - Cliff starts at TGE, then continuous linear unlock until vestingEnd.
 *  - Pricing in native token (ETH or BNB) — no oracle dependency.
 *
 * Security model (centralised sale — be transparent):
 *  - Owner controls: round open/close, TGE date, fund withdrawal.
 *  - totalAllocated / totalClaimed accounting prevents recovering tokens
 *    owed to buyers (C-1 fix).
 *  - Funds can only be withdrawn when no round is active (H-3 fix).
 *  - TGE can only be set after all rounds close (M-2 fix).
 */
contract PresaleVault is Ownable, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    // ─────────────────────────────────────────────────────────────
    // Custom errors — cheaper than string reverts (L-3)
    // ─────────────────────────────────────────────────────────────

    error ZeroAddress();
    error ZeroPrice();
    error ZeroCap();
    error MaxBuyBelowMin();
    error InvalidRound();
    error NoActiveRound();
    error RoundNotOpen();
    error BelowMinBuy();
    error ExceedsMaxBuy();
    error NotWhitelisted();
    error ZeroTokensOut();
    error RoundCapReached();
    error InsufficientVaultBalance();
    error TGEAlreadySet();
    error TGEInPast();
    error TGERoundStillOpen();
    error NothingToWithdraw();
    error WithdrawFailed();
    error WithdrawRoundOpen();
    error RecoverExceedsUnsold();
    error RecoverRoundOpen();
    error VestingNotStarted();
    error CliffNotPassed();
    error NoAllocation();
    error NothingToClaim();
    error VestingExceedsCliff();

    // ─────────────────────────────────────────────────────────────
    // Types
    // ─────────────────────────────────────────────────────────────

    enum Round {
        NONE, // not started
        PRE_SEED, // private, whitelist required
        SEED, // semi-private, whitelist required
        PUBLIC // open to all
    }

    struct RoundConfig {
        uint256 pricePerToken; // native wei per 1e18 presale tokens
        uint256 hardCap; // max native wei raised in this round
        uint256 raised; // running total (preserved when round reopened)
        uint256 minBuy; // minimum purchase in wei
        uint256 maxBuy; // per-address spend cap in wei (within this round)
        bytes32 merkleRoot; // bytes32(0) = no whitelist
        bool open;
    }

    struct VestingPosition {
        uint256 totalTokens; // total allocated across all rounds
        uint256 claimedTokens; // already transferred out
    }

    // ─────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────

    IERC20 public immutable presaleToken;

    // fixed at deploy — immutable saves a SLOAD per read (Slither fix)
    uint256 public immutable cliffDuration;
    uint256 public immutable vestingDuration;

    Round public activeRound;

    mapping(Round => RoundConfig) public rounds;
    mapping(address => VestingPosition) public vestingPositions;
    mapping(address => mapping(Round => uint256)) public spent;

    uint256 public tgeTimestamp;

    // liability accounting — C-1 and H-1 fix
    // locked = totalAllocated - totalClaimed
    // owner can only ever recover: vaultBalance - locked
    uint256 public totalAllocated;
    uint256 public totalClaimed;

    // ─────────────────────────────────────────────────────────────
    // Events
    // ─────────────────────────────────────────────────────────────

    event TokensPurchased(
        address indexed buyer,
        Round indexed round,
        uint256 nativePaid,
        uint256 tokensAllocated
    );
    event VestingClaimed(
        address indexed beneficiary,
        uint256 tokensClaimed,
        uint256 remainingLocked
    );
    event RoundOpened(
        Round indexed round,
        uint256 pricePerToken,
        uint256 hardCap
    );
    event RoundClosed(Round indexed round, uint256 totalRaised);
    event TGESet(uint256 timestamp);
    event FundsWithdrawn(address indexed to, uint256 amount);
    event TokensRecovered(address indexed to, uint256 amount);

    // ─────────────────────────────────────────────────────────────
    // Constructor
    // ─────────────────────────────────────────────────────────────

    /**
     * @param token_           ERC-20 token being sold
     * @param cliffDuration_   Seconds before any tokens unlock (e.g. 90 days = 7776000)
     * @param vestingDuration_ Total vesting window INCLUDING cliff (e.g. 365 days = 31536000)
     *
     * Linear unlock runs from cliffEnd to vestingEnd.
     * Example: cliff=90d, vesting=365d means 275 days of linear release after cliff.
     */
    constructor(
        address token_,
        uint256 cliffDuration_,
        uint256 vestingDuration_
    ) Ownable(msg.sender) {
        if (token_ == address(0)) revert ZeroAddress();
        if (vestingDuration_ <= cliffDuration_) revert VestingExceedsCliff();

        presaleToken = IERC20(token_);
        cliffDuration = cliffDuration_;
        vestingDuration = vestingDuration_;
    }

    // ─────────────────────────────────────────────────────────────
    // Admin: round management
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Open a sale round. Closes the current round first if one is active.
     * @dev    PRE_SEED and SEED should have a merkle root. PUBLIC passes bytes32(0).
     */
    function openRound(
        Round round_,
        uint256 pricePerToken_,
        uint256 hardCap_,
        uint256 minBuy_,
        uint256 maxBuy_,
        bytes32 merkleRoot_
    ) external onlyOwner {
        if (round_ == Round.NONE) revert InvalidRound();
        if (pricePerToken_ == 0) revert ZeroPrice();
        if (hardCap_ == 0) revert ZeroCap();
        if (maxBuy_ < minBuy_) revert MaxBuyBelowMin();

        if (activeRound != Round.NONE) {
            _closeRound();
        }

        rounds[round_] = RoundConfig({
            pricePerToken: pricePerToken_,
            hardCap: hardCap_,
            raised: rounds[round_].raised, // cumulative across re-opens
            minBuy: minBuy_,
            maxBuy: maxBuy_,
            merkleRoot: merkleRoot_,
            open: true
        });

        activeRound = round_;
        emit RoundOpened(round_, pricePerToken_, hardCap_);
    }

    function closeRound() external onlyOwner {
        if (activeRound == Round.NONE) revert NoActiveRound();
        _closeRound();
    }

    function _closeRound() internal {
        Round r = activeRound;
        rounds[r].open = false;
        activeRound = Round.NONE;
        emit RoundClosed(r, rounds[r].raised);
    }

    /**
     * @notice Set TGE timestamp. Starts the vesting clock. One-shot.
     * @dev    Requires all rounds closed — prevents vesting starting mid-sale (M-2 fix).
     */
    function setTGE(uint256 timestamp_) external onlyOwner {
        if (tgeTimestamp != 0) revert TGEAlreadySet();
        if (timestamp_ < block.timestamp) revert TGEInPast();
        if (activeRound != Round.NONE) revert TGERoundStillOpen();

        tgeTimestamp = timestamp_;
        emit TGESet(timestamp_);
    }

    /**
     * @notice Withdraw ETH/BNB to treasury.
     * @dev    H-3 fix: blocked while any round is open.
     *         Slither fix: event emitted before external call.
     */
    function withdrawFunds(address payable to_) external onlyOwner {
        if (to_ == address(0)) revert ZeroAddress();
        if (activeRound != Round.NONE) revert WithdrawRoundOpen();

        uint256 bal = address(this).balance;
        if (bal == 0) revert NothingToWithdraw();

        // emit before external call so event is never lost (Slither reentrancy-events)
        emit FundsWithdrawn(to_, bal);

        (bool ok, ) = to_.call{value: bal}("");
        if (!ok) revert WithdrawFailed();
    }

    /**
     * @notice Recover unsold tokens to treasury.
     * @dev    C-1 fix: can only withdraw tokens NOT owed to existing buyers.
     *         locked   = totalAllocated - totalClaimed
     *         safe max = vaultBalance - locked
     */
    function recoverTokens(address to_, uint256 amount_) external onlyOwner {
        if (to_ == address(0)) revert ZeroAddress(); // M-3 fix
        if (activeRound != Round.NONE) revert RecoverRoundOpen();

        uint256 locked = totalAllocated - totalClaimed;
        uint256 vaultBal = presaleToken.balanceOf(address(this));
        uint256 recoverable = vaultBal > locked ? vaultBal - locked : 0;

        if (amount_ > recoverable) revert RecoverExceedsUnsold();

        emit TokensRecovered(to_, amount_);
        presaleToken.safeTransfer(to_, amount_);
    }

    // ─────────────────────────────────────────────────────────────
    // Pause — emergency stop (L-4)
    // ─────────────────────────────────────────────────────────────

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ─────────────────────────────────────────────────────────────
    // Core: buy
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Purchase presale tokens. Pass merkle proof for private rounds,
     *         empty array for public round.
     *
     * Gas target: <150k. Measured ~122k on happy path (public round, first buy).
     */
    function buyTokens(
        bytes32[] calldata merkleProof_
    ) external payable nonReentrant whenNotPaused {
        Round r = activeRound;
        if (r == Round.NONE) revert NoActiveRound();

        RoundConfig storage cfg = rounds[r];
        if (!cfg.open) revert RoundNotOpen();
        if (msg.value < cfg.minBuy) revert BelowMinBuy();
        if (spent[msg.sender][r] + msg.value > cfg.maxBuy)
            revert ExceedsMaxBuy();

        // whitelist gate — skipped when merkleRoot is zero (public rounds)
        if (cfg.merkleRoot != bytes32(0)) {
            bytes32 leaf = keccak256(abi.encodePacked(msg.sender));
            if (!MerkleProof.verify(merkleProof_, cfg.merkleRoot, leaf))
                revert NotWhitelisted();
        }

        // tokens = payment * 1e18 / pricePerToken
        uint256 tokensOut = (msg.value * 1e18) / cfg.pricePerToken;
        if (tokensOut == 0) revert ZeroTokensOut();

        if (cfg.raised + msg.value > cfg.hardCap) revert RoundCapReached();

        // H-1 fix: check free (unallocated) balance, not raw balance.
        // Without this, we could promise more tokens than the vault holds once
        // already-allocated but unclaimed tokens are accounted for.
        uint256 locked = totalAllocated - totalClaimed;
        uint256 vaultFree = presaleToken.balanceOf(address(this)) - locked;
        if (tokensOut > vaultFree) revert InsufficientVaultBalance();

        // ── effects (all state updates before any transfer) ────────
        cfg.raised += msg.value;
        spent[msg.sender][r] += msg.value;
        totalAllocated += tokensOut;
        vestingPositions[msg.sender].totalTokens += tokensOut;

        emit TokensPurchased(msg.sender, r, msg.value, tokensOut);
    }

    // ─────────────────────────────────────────────────────────────
    // Core: claim
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Claim unlocked tokens. Continuous linear release after cliff ends.
     */
    function claimVested() external nonReentrant whenNotPaused {
        if (tgeTimestamp == 0) revert VestingNotStarted();
        if (block.timestamp < tgeTimestamp + cliffDuration)
            revert CliffNotPassed();

        VestingPosition storage pos = vestingPositions[msg.sender];
        if (pos.totalTokens == 0) revert NoAllocation();

        uint256 claimable = _claimableAmount(pos);
        if (claimable == 0) revert NothingToClaim();

        // effects before transfer
        pos.claimedTokens += claimable;
        totalClaimed += claimable;

        presaleToken.safeTransfer(msg.sender, claimable);

        emit VestingClaimed(
            msg.sender,
            claimable,
            pos.totalTokens - pos.claimedTokens
        );
    }

    // ─────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────

    function claimableAmount(address user_) external view returns (uint256) {
        if (tgeTimestamp == 0) return 0;
        if (block.timestamp < tgeTimestamp + cliffDuration) return 0;
        return _claimableAmount(vestingPositions[user_]);
    }

    /**
     * @notice Tokens the owner can currently recover (vault balance minus locked obligations).
     */
    function recoverableTokens() external view returns (uint256) {
        uint256 locked = totalAllocated - totalClaimed;
        uint256 vaultBal = presaleToken.balanceOf(address(this));
        return vaultBal > locked ? vaultBal - locked : 0;
    }

    function getRoundConfig(
        Round round_
    ) external view returns (RoundConfig memory) {
        return rounds[round_];
    }

    function getVestingPosition(
        address user_
    ) external view returns (VestingPosition memory) {
        return vestingPositions[user_];
    }

    function totalRaised() external view returns (uint256) {
        return
            rounds[Round.PRE_SEED].raised +
            rounds[Round.SEED].raised +
            rounds[Round.PUBLIC].raised;
    }

    // ─────────────────────────────────────────────────────────────
    // Internal helpers
    // ─────────────────────────────────────────────────────────────

    function _claimableAmount(
        VestingPosition storage pos
    ) internal view returns (uint256) {
        if (pos.totalTokens == 0) return 0;

        uint256 cliffEnd = tgeTimestamp + cliffDuration;
        uint256 vestEnd = tgeTimestamp + vestingDuration;

        if (block.timestamp < cliffEnd) return 0;
        if (block.timestamp >= vestEnd)
            return pos.totalTokens - pos.claimedTokens;

        uint256 linearDuration = vestingDuration - cliffDuration;
        uint256 elapsed = block.timestamp - cliffEnd;
        uint256 unlocked = (pos.totalTokens * elapsed) / linearDuration;

        if (unlocked <= pos.claimedTokens) return 0;
        return unlocked - pos.claimedTokens;
    }

    // ─────────────────────────────────────────────────────────────
    // Safety
    // ─────────────────────────────────────────────────────────────

    receive() external payable {
        revert("use buyTokens()");
    }
}
