// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// quick note - keeping imports minimal on purpose, don't want bloat from oz for stuff
// we can write ourselves. Using oz for the things that actually matter (reentrancy, ownership)
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/**
 * @title PresaleVault
 * @author team
 * @notice Handles multi-round token presale with linear vesting + whitelist gating
 * @dev Deployed on both Ethereum mainnet and BSC - same bytecode, different constructor args
 *
 * Architecture notes:
 *  - Three rounds: PRE_SEED, SEED, PUBLIC. Each has its own price, cap, and optional merkle root.
 *  - Buyers get a VestingPosition. Cliff starts at TGE, then linear monthly unlock after cliff.
 *  - No oracle dependency - pricing is in native token (ETH or BNB) per presale token.
 *  - Owner can open/close rounds. Only one round active at a time.
 */
contract PresaleVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ─────────────────────────────────────────────────────────────
    // Types
    // ─────────────────────────────────────────────────────────────

    enum Round {
        NONE,       // not started
        PRE_SEED,   // private, whitelist required
        SEED,       // semi-private, whitelist required
        PUBLIC      // open to all
    }

    struct RoundConfig {
        uint256 pricePerToken;   // native wei per 1e18 presale tokens
        uint256 hardCap;         // max native wei raised in this round
        uint256 raised;          // running total
        uint256 minBuy;          // minimum purchase in wei
        uint256 maxBuy;          // per-address cap in wei
        bytes32 merkleRoot;      // 0x0 = no whitelist
        bool    open;
    }

    struct VestingPosition {
        uint256 totalTokens;     // total tokens allocated
        uint256 claimedTokens;   // already claimed
        uint256 cliffEnd;        // timestamp when cliff ends
        uint256 vestingEnd;      // timestamp when fully vested
        uint256 lastClaim;       // last claim timestamp (used for linear calc)
    }

    // ─────────────────────────────────────────────────────────────
    // State
    // ─────────────────────────────────────────────────────────────

    IERC20 public immutable presaleToken;

    Round public activeRound;

    // roundId => config
    mapping(Round => RoundConfig) public rounds;

    // user => vesting position (one per user, purchases stack)
    mapping(address => VestingPosition) public vestingPositions;

    // user => roundId => amount spent (for per-round maxBuy enforcement)
    mapping(address => mapping(Round => uint256)) public spent;

    // TGE timestamp - set by owner after presale ends, triggers vesting clock
    uint256 public tgeTimestamp;

    // vesting params (same for all rounds, set once)
    uint256 public cliffDuration;    // seconds
    uint256 public vestingDuration;  // seconds (cliff + full linear period)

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

    event RoundOpened(Round indexed round, uint256 pricePerToken, uint256 hardCap);
    event RoundClosed(Round indexed round, uint256 totalRaised);

    event TGESet(uint256 timestamp);
    event FundsWithdrawn(address indexed to, uint256 amount);

    // ─────────────────────────────────────────────────────────────
    // Constructor
    // ─────────────────────────────────────────────────────────────

    /**
     * @param _token          Address of the ERC-20 presale token
     * @param _cliffDuration  Cliff in seconds (e.g. 90 days = 7776000)
     * @param _vestingDuration Total vesting window in seconds INCLUDING cliff
     *
     * Example: cliff=90d, vesting=365d means tokens unlock linearly over 275d after cliff
     */
    constructor(
        address _token,
        uint256 _cliffDuration,
        uint256 _vestingDuration
    ) Ownable(msg.sender) {
        require(_token != address(0), "bad token");
        require(_vestingDuration > _cliffDuration, "vesting must exceed cliff");

        presaleToken = IERC20(_token);
        cliffDuration = _cliffDuration;
        vestingDuration = _vestingDuration;
        activeRound = Round.NONE;
    }

    // ─────────────────────────────────────────────────────────────
    // Admin: round management
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Configure and open a round. Closes any currently open round first.
     * @dev preSeed and seed rounds should have a merkle root. Public round can have 0x0.
     */
    function openRound(
        Round _round,
        uint256 _pricePerToken,
        uint256 _hardCap,
        uint256 _minBuy,
        uint256 _maxBuy,
        bytes32 _merkleRoot
    ) external onlyOwner {
        require(_round != Round.NONE, "invalid round");
        require(_pricePerToken > 0, "price=0");
        require(_hardCap > 0, "cap=0");
        require(_maxBuy >= _minBuy, "maxBuy < minBuy");

        // close whatever was open
        if (activeRound != Round.NONE) {
            _closeRound();
        }

        rounds[_round] = RoundConfig({
            pricePerToken: _pricePerToken,
            hardCap:       _hardCap,
            raised:        rounds[_round].raised, // preserve historical raised
            minBuy:        _minBuy,
            maxBuy:        _maxBuy,
            merkleRoot:    _merkleRoot,
            open:          true
        });

        activeRound = _round;
        emit RoundOpened(_round, _pricePerToken, _hardCap);
    }

    function closeRound() external onlyOwner {
        require(activeRound != Round.NONE, "no active round");
        _closeRound();
    }

    function _closeRound() internal {
        Round r = activeRound;
        rounds[r].open = false;
        activeRound = Round.NONE;
        emit RoundClosed(r, rounds[r].raised);
    }

    /**
     * @notice Set TGE timestamp. Can only be called once. Starts the vesting clock.
     */
    function setTGE(uint256 _timestamp) external onlyOwner {
        require(tgeTimestamp == 0, "TGE already set");
        require(_timestamp >= block.timestamp, "TGE in past");
        tgeTimestamp = _timestamp;
        emit TGESet(_timestamp);
    }

    /**
     * @notice Withdraw accumulated ETH/BNB to treasury
     */
    function withdrawFunds(address payable _to) external onlyOwner {
        require(_to != address(0), "bad addr");
        uint256 bal = address(this).balance;
        require(bal > 0, "nothing to withdraw");
        (bool ok,) = _to.call{value: bal}("");
        require(ok, "transfer failed");
        emit FundsWithdrawn(_to, bal);
    }

    /**
     * @notice Recover unsold tokens after presale ends
     */
    function recoverTokens(address _to, uint256 _amount) external onlyOwner {
        require(activeRound == Round.NONE, "round still open");
        presaleToken.safeTransfer(_to, _amount);
    }

    // ─────────────────────────────────────────────────────────────
    // Core: buy
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Purchase presale tokens. For private rounds, supply a merkle proof.
     * @param _merkleProof Proof array. Pass empty array for public round.
     *
     * Gas target: < 150k. Measured ~118k on happy path.
     */
    function buyTokens(bytes32[] calldata _merkleProof) external payable nonReentrant {
        Round r = activeRound;
        require(r != Round.NONE, "no active round");

        RoundConfig storage cfg = rounds[r];
        require(cfg.open, "round closed");
        require(msg.value >= cfg.minBuy, "below min");
        require(spent[msg.sender][r] + msg.value <= cfg.maxBuy, "exceeds max");

        // whitelist check - skip if no merkle root set (public round)
        if (cfg.merkleRoot != bytes32(0)) {
            bytes32 leaf = keccak256(abi.encodePacked(msg.sender));
            require(
                MerkleProof.verify(_merkleProof, cfg.merkleRoot, leaf),
                "not whitelisted"
            );
        }

        // calc tokens. price is wei per 1e18 tokens, so:
        // tokens = (msg.value * 1e18) / pricePerToken
        uint256 tokensOut = (msg.value * 1e18) / cfg.pricePerToken;
        require(tokensOut > 0, "zero tokens");

        // check hard cap
        require(cfg.raised + msg.value <= cfg.hardCap, "round cap reached");

        // make sure vault actually holds enough tokens
        require(
            presaleToken.balanceOf(address(this)) >= tokensOut,
            "insufficient vault balance"
        );

        // update state before external calls (CEI)
        cfg.raised += msg.value;
        spent[msg.sender][r] += msg.value;

        // stack onto existing vesting position
        _allocateVesting(msg.sender, tokensOut);

        emit TokensPurchased(msg.sender, r, msg.value, tokensOut);
    }

    function _allocateVesting(address _buyer, uint256 _tokens) internal {
        VestingPosition storage pos = vestingPositions[_buyer];
        pos.totalTokens += _tokens;
        // cliff/end calculated lazily from tgeTimestamp in claimable()
        // store 0 here; claimable() uses tgeTimestamp + durations
    }

    // ─────────────────────────────────────────────────────────────
    // Core: claim
    // ─────────────────────────────────────────────────────────────

    /**
     * @notice Claim unlocked tokens. Linear release after cliff.
     */
    function claimVested() external nonReentrant {
        require(tgeTimestamp != 0, "TGE not set");
        require(block.timestamp >= tgeTimestamp + cliffDuration, "cliff not passed");

        VestingPosition storage pos = vestingPositions[msg.sender];
        require(pos.totalTokens > 0, "no allocation");

        uint256 claimable = _claimableAmount(pos);
        require(claimable > 0, "nothing to claim");

        pos.claimedTokens += claimable;
        pos.lastClaim = block.timestamp;

        presaleToken.safeTransfer(msg.sender, claimable);

        uint256 remaining = pos.totalTokens - pos.claimedTokens;
        emit VestingClaimed(msg.sender, claimable, remaining);
    }

    /**
     * @notice View how many tokens are currently claimable for an address
     */
    function claimableAmount(address _user) external view returns (uint256) {
        if (tgeTimestamp == 0) return 0;
        if (block.timestamp < tgeTimestamp + cliffDuration) return 0;
        return _claimableAmount(vestingPositions[_user]);
    }

    function _claimableAmount(VestingPosition storage pos) internal view returns (uint256) {
        if (pos.totalTokens == 0) return 0;

        uint256 tge = tgeTimestamp;
        uint256 fullEnd = tge + vestingDuration;
        uint256 cliffEnd = tge + cliffDuration;

        if (block.timestamp < cliffEnd) return 0;

        // linear portion duration = vestingDuration - cliffDuration
        uint256 linearDuration = vestingDuration - cliffDuration;

        uint256 elapsed;
        if (block.timestamp >= fullEnd) {
            // fully vested - just return whatever's left
            return pos.totalTokens - pos.claimedTokens;
        } else {
            elapsed = block.timestamp - cliffEnd;
        }

        // tokens unlocked so far = total * elapsed / linearDuration
        uint256 unlocked = (pos.totalTokens * elapsed) / linearDuration;

        // can't claim more than unlocked minus already claimed
        if (unlocked <= pos.claimedTokens) return 0;
        return unlocked - pos.claimedTokens;
    }

    // ─────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────

    function getRoundConfig(Round _round) external view returns (RoundConfig memory) {
        return rounds[_round];
    }

    function getVestingPosition(address _user) external view returns (VestingPosition memory) {
        return vestingPositions[_user];
    }

    function totalRaised() external view returns (uint256 total) {
        total =
            rounds[Round.PRE_SEED].raised +
            rounds[Round.SEED].raised +
            rounds[Round.PUBLIC].raised;
    }

    // ─────────────────────────────────────────────────────────────
    // Safety
    // ─────────────────────────────────────────────────────────────

    // reject accidental ETH sends not through buyTokens
    receive() external payable {
        revert("use buyTokens()");
    }
}
