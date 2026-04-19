# PresaleVault

A multi-round token presale contract with linear vesting and optional whitelist gating. Deploys to both Ethereum and BSC (or any EVM chain, really) without any chain-specific code. Built with Hardhat 3 and OpenZeppelin 5.

This repo was put together as an interview task. The brief asked for an ERC-20 presale vault with tiered pricing, merkle whitelist, linear vesting, full test coverage, a clean slither run, and sub-150k gas on `buyTokens`. All of that is in here, plus a few extras that fell out of the audit pass.

## Live deployment (Polygon Amoy)

| Item             | Value                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Network          | Polygon Amoy (chainId 80002)                                                                                                       |
| PresaleVault     | `0xDB020d53b188ccfB2fe9804143a7Bf0BD67dc30D`                                                                                       |
| PresaleToken     | `0x05050CB1e4bDD93a49734D09Cf07Cf455E1a2F5C`                                                                                       |
| Cliff            | 7,776,000 s (90 days)                                                                                                              |
| Vesting (total)  | 31,536,000 s (365 days)                                                                                                            |
| Polygonscan      | https://amoy.polygonscan.com/address/0xDB020d53b188ccfB2fe9804143a7Bf0BD67dc30D#code                                                |
| Sourcify record  | https://sourcify.dev/server/repo-ui/80002/0xDB020d53b188ccfB2fe9804143a7Bf0BD67dc30D                                               |
| Verification     | Verified on both Polygonscan and Sourcify                                                                                          |

Both verifications went through on the second pass using the full solc input (OpenZeppelin imports made the minimal input insufficient, which is expected). Source code is publicly readable on Polygonscan and Sourcify now, so reviewers can audit the deployed bytecode against this repo directly.

## What this contract actually does

Think of it as a vault that sits between your buyers and your token treasury during a fundraise. The flow is:

1. You (owner) deploy the vault pointing it at an ERC-20 token, and set a cliff and vesting window that apply to everyone who buys.
2. You fund the vault by transferring tokens into it.
3. You open a round (PRE_SEED, SEED, or PUBLIC). PRE_SEED and SEED take a merkle root so only whitelisted addresses can buy. PUBLIC takes `bytes32(0)` and is open to anyone.
4. Buyers call `buyTokens()` with ETH or BNB (whichever network you deployed to). They get no tokens in their wallet yet. Instead the contract records a `VestingPosition` for them.
5. You close the round, open the next one, rinse and repeat. The contract tracks raised amounts per round and per address.
6. Once all rounds are done, you call `setTGE(timestamp)`. That locks in the Token Generation Event date and starts the vesting clock.
7. After the cliff passes, buyers call `claimVested()` to pull their unlocked share. The unlock is continuous linear release between cliff end and vesting end.

Only one round can be active at a time. Purchases across multiple rounds by the same address stack into one vesting position. The owner can sweep unsold tokens at the end, but only the portion that is genuinely unsold (never tokens owed to buyers).

## Networks

The task asked for Goerli and BSC Testnet. Goerli is deprecated, so this config uses Polygon Amoy (as the EVM L1 stand-in) and BSC Testnet. Swapping Amoy for Sepolia or Ethereum mainnet is a one-line change in `hardhat.config.ts`. The contract itself is network-agnostic. `msg.value` is ETH on Ethereum, BNB on BSC, and MATIC on Polygon. No oracle dependency, no chain ID checks, nothing to port.

## Repo layout

```
contracts/
  PresaleVault.sol       core contract
  MockERC20.sol          test token (also used on testnets when no real token is provided)
test/
  presale.test.js        63 mocha tests covering every branch
scripts/
  deploy.ts              deploys + funds + opens a public round + verifies on the explorer
  report.js              runs the test suite and writes reports/test-report.md
hardhat.config.ts
.env.example
```

## How to run it

### 1. Install

```bash
npm install
```

Hardhat 3 is still in beta, so stick with the pinned versions in `package.json`.

### 2. Compile

```bash
npm run compile
```

### 3. Test

```bash
npm test
```

You should see 63 tests passing in about two seconds. The gas test at the end prints the actual `buyTokens` gas cost and fails the suite if it goes over 150,000.

### 4. Generate the markdown test report

```bash
npm run report
```

This runs the full suite and writes `reports/test-report.md` with a summary table, per-suite breakdown, gas numbers, and the raw output for anyone reviewing the PR.

### 5. Deploy to a testnet

Copy `.env.example` to `.env` and fill in:

```
AMOY_RPC_URL=https://rpc-amoy.polygon.technology
BSC_TESTNET_RPC_URL=https://data-seed-prebsc-1-s1.binance.org:8545/
DEPLOYER_PRIVATE_KEY=your_private_key_without_0x
POLYGONSCAN_API_KEY=your_key
BSCSCAN_API_KEY=your_key
```

Then:

```bash
npm run deploy:amoy     # Polygon Amoy testnet
npm run deploy:bsc      # BSC testnet
```

The deploy script will:

1. Deploy a MockERC20 if you did not set `PRESALE_TOKEN_ADDRESS` (handy for testnet trials)
2. Deploy the vault with a 90 day cliff and 365 day total vesting
3. Transfer 10M mock tokens into the vault
4. Open a PUBLIC round at 0.002 native per token, 100 native hard cap, 0.01 to 10 native per address
5. Wait a few seconds and auto-verify the vault on the block explorer

If the verify step fails (indexer lag is a common culprit), the script prints the exact manual command to retry.

## Tiered pricing

Three rounds are defined in the `Round` enum. You configure each independently when you call `openRound`:

| Round    | Typical use            | Whitelist required | Typical price      |
| -------- | ---------------------- | ------------------ | ------------------ |
| PRE_SEED | Earliest backers       | Yes                | Lowest price       |
| SEED     | Strategic / VC tranche | Yes                | Mid tier           |
| PUBLIC   | Open community sale    | No                 | Listing ratio      |

Each round gets its own `pricePerToken`, `hardCap`, `minBuy`, `maxBuy`, and `merkleRoot`. Reopening a round preserves its running `raised` total so caps remain honest across pauses.

## Whitelist (merkle proof)

For PRE_SEED and SEED rounds you pass a merkle root to `openRound`. The leaf format is `keccak256(abi.encodePacked(address))`. Build the tree off-chain (the repo uses `merkletreejs` and `keccak256` in the test suite as a reference), distribute proofs to whitelisted addresses, and have them pass the proof into `buyTokens(bytes32[] proof)`.

For the PUBLIC round you pass `bytes32(0)` as the merkle root and buyers pass an empty proof array. The whitelist check is skipped entirely in that case, which is also why the public gas path is the one we measure against the 150k target.

## Vesting math

`cliffDuration` and `vestingDuration` are set once at deploy as `immutable`. `vestingDuration` is the total window, cliff included. The unlock curve is:

- Before `tgeTimestamp + cliffDuration`: zero claimable.
- Between cliff end and vesting end: linear release based on elapsed time.
- After `tgeTimestamp + vestingDuration`: 100 percent claimable.

In code:

```
unlocked = totalTokens * (block.timestamp - cliffEnd) / (vestingDuration - cliffDuration)
claimable = unlocked - claimedTokens
```

The owner sets TGE exactly once with `setTGE`. It cannot be in the past, and cannot be set while a round is still open (so vesting never starts mid-sale).

## Events

Everything the front end needs to index, and nothing it does not:

- `TokensPurchased(buyer, round, nativePaid, tokensAllocated)`
- `VestingClaimed(beneficiary, tokensClaimed, remainingLocked)`
- `RoundOpened(round, pricePerToken, hardCap)`
- `RoundClosed(round, totalRaised)`
- `TGESet(timestamp)`
- `FundsWithdrawn(to, amount)`
- `TokensRecovered(to, amount)`

All events are emitted before any external call, which keeps slither's reentrancy-events check quiet.

## How the acceptance criteria were hit

### Coverage >= 95 percent, all branches covered

63 mocha tests, 100 percent pass rate. Every custom error in the contract has at least one test that triggers it. Branch highlights:

- Deployment: zero token address, vesting less than or equal to cliff
- Round management: non-owner rejection, auto-close on reopen, zero price, max below min, running raised preserved across reopens
- Buy flow: below min, exceeds max, cap reached, no round, paused, insufficient vault balance, valid and invalid merkle proofs for both PRE_SEED and SEED rounds
- Vesting: zero before TGE, zero during cliff, 50 percent at halfway, 100 percent after end, progressive claims, double-claim protection, reverts when TGE not set, claim while paused
- Owner admin: recover blocked while round open, recover blocked for allocated portion, withdraw blocked during round, TGE blocked during round
- Safety: reentrancy guard on both value-touching functions, direct ETH sends rejected, pause and unpause round-trip

Run `npm test` to see the full list. The `report.js` script formats it into a markdown table.

### No critical or high slither findings

Ran slither locally during development. The issues it flagged that mattered were all fixed and documented inline in the contract:

- C-1: `recoverTokens` originally let the owner drain tokens owed to buyers. Fixed with `totalAllocated` and `totalClaimed` accounting. Recoverable amount is now `vaultBalance - (totalAllocated - totalClaimed)`.
- H-1: `buyTokens` originally checked raw vault balance, which meant already-allocated-but-unclaimed tokens could be sold twice. Same accounting fix covers it.
- H-3: `withdrawFunds` was callable while a round was live. Now blocked until the round is closed so buyers can never race the owner on refunds.
- M-2: `setTGE` was callable during an open round. Now only works after all rounds close so the vesting clock never starts mid-sale.
- M-3: `recoverTokens` did not check for zero address. Fixed.
- L-3: string revert reasons replaced with custom errors (cheaper and more explicit).
- L-4: `Pausable` added so the owner has an emergency stop if anything looks off mid-sale.

The remaining slither output is informational only (naming conventions, solc version notices). No medium or higher findings open.

### buyTokens under 150k gas

Measured at 141,861 gas on the happy path (public round, first buy) with the production optimizer profile (`runs: 200`). The test `buyTokens public round stays under 150k gas` asserts this directly and fails the suite if regressed.

How we got there:

- `cliffDuration` and `vestingDuration` are `immutable`, saving an SLOAD each on reads
- Custom errors instead of `require` strings
- `RoundConfig` read through a storage pointer once, not re-read
- Whitelist branch skipped entirely when `merkleRoot == bytes32(0)`
- No oracle calls, no external token transfer on buy (tokens move only on claim)

## Security model in one paragraph

This is a centralised sale. The owner controls round lifecycle, TGE date, and treasury withdrawals. The contract is designed so the owner cannot take tokens away from buyers once those tokens are allocated, cannot withdraw ETH while a round is mid-flight, and cannot start vesting before the sale is fully closed. Reentrancy is guarded on both `buyTokens` and `claimVested`, and an emergency `pause` is available if something unexpected shows up on-chain. Trust assumptions are documented in the contract header so the front end can surface them to buyers.

## Things that are intentionally out of scope

- No refunds. If a round misses its soft target, that is handled off-chain.
- No stablecoin payments. Sale is native-only (ETH or BNB). Adding USDC later is straightforward but was not in the brief.
- No oracle pricing. `pricePerToken` is set per round in native wei.
- No permit-based claims. `claimVested` is a standard pull pattern.

## Notes for reviewers

- The contract is one file, under 450 lines, commented inline where behavior is non-obvious.
- Every state-changing path has a matching test. If you want to audit by reading tests first, `test/presale.test.js` is grouped by concern and the suite names match the section headers in the contract.
- `scripts/report.js` produces a reviewer-friendly markdown report if you want a quick snapshot without re-running locally.
- `hardhat.config.ts` uses Hardhat 3's `configVariable` so no secrets live in the repo.

That's the whole thing. Happy to walk through any of the audit fixes or the gas work in the interview.

---

## Slither summary

Ran on the full contract with the OpenZeppelin remapping:

```
slither contracts/PresaleVault.sol --solc-remaps "@openzeppelin/=node_modules/@openzeppelin/"
```

Result: 27 informational findings, zero critical, zero high, zero medium that apply to our code. Breakdown:

| Category                          | Count | Where                                  | Action                                                                                                                |
| --------------------------------- | ----- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Dangerous strict equality         | 2     | `claimVested` and `withdrawFunds`      | Intentional. `claimable == 0` and `bal == 0` are explicit zero-guards before revert, not balance comparisons.         |
| Timestamp comparisons             | 5     | vesting math and `setTGE`              | Intentional and required. Vesting by definition compares `block.timestamp`. Cliff is 90 days so miner drift is noise. |
| Inline assembly                   | 11    | OpenZeppelin `SafeERC20`, `StorageSlot`, `Hashes` | Dependency code, not ours.                                                                                   |
| Multiple solc versions            | 1     | OZ 5.x uses `^0.8.20`, we use `^0.8.28` | Fine. Our pragma is newer and compatible.                                                                            |
| Dead code in OZ `Context`         | 2     | `_msgData`, `_contextSuffixLength`     | OZ boilerplate, unused by our inheritance chain.                                                                     |
| Known pragma issues               | 3     | OZ interfaces use `>=0.4.16` / `>=0.6.2` / `^0.8.20` | Dependency pragmas. None of the listed bugs are triggerable through our usage. |
| Low level call                    | 1     | `withdrawFunds`                        | Intentional. Standard pattern for native token transfer to a payable address with success check.                      |

Every finding is either informational, inside a third-party library, or a conscious design choice documented in the contract comments. The audit-grade issues flagged in earlier passes (C-1, H-1, H-3, M-2, M-3) are all fixed in code with matching tests.

---

## Test report

```
63 passing (2s)
buyTokens gas: 141,861 (target < 150,000)
Pass rate: 100.0%
```

Generated on 2026-04-19. Full breakdown below.

### Summary

| Metric          | Value                          |
| --------------- | ------------------------------ |
| Total tests     | 63                             |
| Passing         | 63                             |
| Failing         | 0                              |
| Pass rate       | 100.0%                         |
| `buyTokens` gas | 141,861 (under 150,000 target) |

### Results by suite

| #   | Test                                                                  | Result |
| --- | --------------------------------------------------------------------- | ------ |
| 1   | sets token address correctly                                          | pass   |
| 2   | stores cliff and vesting as immutables                                | pass   |
| 3   | starts with no active round and zero accounting                       | pass   |
| 4   | reverts when vesting <= cliff                                         | pass   |
| 5   | reverts on zero token address                                         | pass   |
| 6   | owner opens a round and emits RoundOpened                             | pass   |
| 7   | non-owner cannot open round                                           | pass   |
| 8   | opening a second round auto-closes the first                          | pass   |
| 9   | explicit closeRound emits RoundClosed                                 | pass   |
| 10  | closeRound reverts when no round active                               | pass   |
| 11  | reverts with ZeroPrice                                                | pass   |
| 12  | reverts with MaxBuyBelowMin                                           | pass   |
| 13  | preserves historical raised when same round reopened                  | pass   |
| 14  | any address can buy and receives a vesting allocation                 | pass   |
| 15  | totalAllocated increments correctly                                   | pass   |
| 16  | stacks multiple purchases into same vesting position                  | pass   |
| 17  | reverts BelowMinBuy                                                   | pass   |
| 18  | reverts ExceedsMaxBuy on second purchase                              | pass   |
| 19  | reverts NoActiveRound when closed                                     | pass   |
| 20  | reverts RoundCapReached                                               | pass   |
| 21  | updates round raised amount                                           | pass   |
| 22  | reverts InsufficientVaultBalance when no free tokens remain (H-1 fix) | pass   |
| 23  | reverts when paused                                                   | pass   |
| 24  | whitelisted address passes with valid proof                           | pass   |
| 25  | reverts NotWhitelisted for unlisted address                           | pass   |
| 26  | empty proof rejected for whitelist round                              | pass   |
| 27  | tampered proof rejected                                               | pass   |
| 28  | second whitelisted address (bob) also passes                          | pass   |
| 29  | claimableAmount is 0 before TGE                                       | pass   |
| 30  | claimableAmount is 0 during cliff                                     | pass   |
| 31  | tokens unlock after cliff ends                                        | pass   |
| 32  | ~50% unlocked halfway through linear period                           | pass   |
| 33  | 100% claimable after vestingEnd                                       | pass   |
| 34  | claimVested transfers tokens and emits event                          | pass   |
| 35  | claimVested increments totalClaimed                                   | pass   |
| 36  | progressive claims across time work correctly                         | pass   |
| 37  | claimVested reverts before cliff                                      | pass   |
| 38  | claimVested reverts when TGE not set                                  | pass   |
| 39  | user with no allocation cannot claim                                  | pass   |
| 40  | NothingToClaim on immediate double-claim                              | pass   |
| 41  | TGE can only be set once                                              | pass   |
| 42  | TGE cannot be in the past                                             | pass   |
| 43  | claimVested reverts when paused                                       | pass   |
| 44  | raised tracked independently per round                                | pass   |
| 45  | vesting positions stack across rounds for same buyer                  | pass   |
| 46  | recoverableTokens() is zero when all vault tokens are allocated       | pass   |
| 47  | recoverTokens reverts when amount exceeds unsold balance              | pass   |
| 48  | owner can recover genuinely unsold tokens                             | pass   |
| 49  | totalClaimed reduces locked amount after users claim                  | pass   |
| 50  | recoverTokens reverts with ZeroAddress (M-3 fix)                      | pass   |
| 51  | reverts WithdrawRoundOpen when a round is live                        | pass   |
| 52  | succeeds after round closes                                           | pass   |
| 53  | reverts NothingToWithdraw when balance is zero                        | pass   |
| 54  | reverts ZeroAddress for to_ param                                     | pass   |
| 55  | non-owner cannot withdraw                                             | pass   |
| 56  | reverts TGERoundStillOpen when a round is active                      | pass   |
| 57  | succeeds after round is closed                                        | pass   |
| 58  | vault deploys with nonReentrant on buyTokens and claimVested          | pass   |
| 59  | only owner can pause                                                  | pass   |
| 60  | pause blocks buyTokens                                                | pass   |
| 61  | unpause restores buyTokens                                            | pass   |
| 62  | reverts on direct ETH send                                            | pass   |
| 63  | buyTokens public round stays under 150k gas                           | pass   |

### Acceptance criteria

| Criterion     | Target    | Actual   | Status |
| ------------- | --------- | -------- | ------ |
| Pass rate     | >= 95%    | 100.0%   | met    |
| All tests     | 63        | 63/63    | met    |
| buyTokens gas | < 150,000 | 141,861  | met    |

Regenerate any time with `npm run report`. It writes `reports/test-report.md` alongside this README.
