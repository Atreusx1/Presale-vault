# PresaleVault — Test Report

**Generated:** 2026-04-19 14:19:56 UTC
**Status:** ✅ PASSED

---

## Summary

| Metric | Value |
|--------|-------|
| Total tests | 63 |
| Passing | 63 |
| Failing | 0 |
| Pass rate | 100.0% |
| `buyTokens` gas | ✅ 1,41,861 (< 150,000 target) |

---

## Results by Suite

### ✅ PresaleVault (63/63)

| # | Test | Result | Time |
|---|------|--------|------|
| 1 | sets token address correctly | ✔ | — |
| 2 | stores cliff and vesting as immutables | ✔ | — |
| 3 | starts with no active round and zero accounting | ✔ | — |
| 4 | reverts when vesting <= cliff | ✔ | — |
| 5 | reverts on zero token address | ✔ | — |
| 6 | owner opens a round and emits RoundOpened | ✔ | — |
| 7 | non-owner cannot open round | ✔ | — |
| 8 | opening a second round auto-closes the first | ✔ | — |
| 9 | explicit closeRound emits RoundClosed | ✔ | — |
| 10 | closeRound reverts when no round active | ✔ | — |
| 11 | reverts with ZeroPrice | ✔ | — |
| 12 | reverts with MaxBuyBelowMin | ✔ | — |
| 13 | preserves historical raised when same round reopened | ✔ | — |
| 14 | any address can buy and receives a vesting allocation | ✔ | — |
| 15 | totalAllocated increments correctly | ✔ | — |
| 16 | stacks multiple purchases into same vesting position | ✔ | — |
| 17 | reverts BelowMinBuy | ✔ | — |
| 18 | reverts ExceedsMaxBuy on second purchase | ✔ | — |
| 19 | reverts NoActiveRound when closed | ✔ | — |
| 20 | reverts RoundCapReached | ✔ | — |
| 21 | updates round raised amount | ✔ | — |
| 22 | reverts InsufficientVaultBalance when no free tokens remain (H-1 fix) | ✔ | — |
| 23 | reverts when paused | ✔ | — |
| 24 | whitelisted address passes with valid proof | ✔ | — |
| 25 | reverts NotWhitelisted for unlisted address | ✔ | — |
| 26 | empty proof rejected for whitelist round | ✔ | — |
| 27 | tampered proof rejected | ✔ | — |
| 28 | second whitelisted address (bob) also passes | ✔ | — |
| 29 | claimableAmount is 0 before TGE | ✔ | — |
| 30 | claimableAmount is 0 during cliff | ✔ | — |
| 31 | tokens unlock after cliff ends | ✔ | — |
| 32 | ~50% unlocked halfway through linear period | ✔ | — |
| 33 | 100% claimable after vestingEnd | ✔ | — |
| 34 | claimVested transfers tokens and emits event | ✔ | — |
| 35 | claimVested increments totalClaimed | ✔ | — |
| 36 | progressive claims across time work correctly | ✔ | — |
| 37 | claimVested reverts before cliff | ✔ | — |
| 38 | claimVested reverts when TGE not set | ✔ | — |
| 39 | user with no allocation cannot claim | ✔ | — |
| 40 | NothingToClaim on immediate double-claim | ✔ | — |
| 41 | TGE can only be set once | ✔ | — |
| 42 | TGE cannot be in the past | ✔ | — |
| 43 | claimVested reverts when paused | ✔ | — |
| 44 | raised tracked independently per round | ✔ | — |
| 45 | vesting positions stack across rounds for same buyer | ✔ | — |
| 46 | recoverableTokens() is zero when all vault tokens are allocated | ✔ | — |
| 47 | recoverTokens reverts when amount exceeds unsold balance | ✔ | — |
| 48 | owner can recover genuinely unsold tokens | ✔ | — |
| 49 | totalClaimed reduces locked amount after users claim | ✔ | — |
| 50 | recoverTokens reverts with ZeroAddress (M-3 fix) | ✔ | — |
| 51 | reverts WithdrawRoundOpen when a round is live | ✔ | — |
| 52 | succeeds after round closes | ✔ | — |
| 53 | reverts NothingToWithdraw when balance is zero | ✔ | — |
| 54 | reverts ZeroAddress for to_ param | ✔ | — |
| 55 | non-owner cannot withdraw | ✔ | — |
| 56 | reverts TGERoundStillOpen when a round is active | ✔ | — |
| 57 | succeeds after round is closed | ✔ | — |
| 58 | vault deploys with nonReentrant on buyTokens and claimVested | ✔ | — |
| 59 | only owner can pause | ✔ | — |
| 60 | pause blocks buyTokens | ✔ | — |
| 61 | unpause restores buyTokens | ✔ | — |
| 62 | reverts on direct ETH send | ✔ | — |
| 63 | buyTokens public round stays under 150k gas | ✔ | — |

---

## Acceptance Criteria

| Criterion | Target | Actual | Status |
|-----------|--------|--------|--------|
| Pass rate | ≥ 95% | 100.0% | ✅ |
| All tests | 63 | 63/63 | ✅ |
| buyTokens gas | < 150,000 | 1,41,861 | ✅ |

---

## Raw Output

```
No contracts to compile

Running Solidity tests


Running Mocha tests


  PresaleVault
    Deployment
      ✔ sets token address correctly
      ✔ stores cliff and vesting as immutables
      ✔ starts with no active round and zero accounting
      ✔ reverts when vesting <= cliff
      ✔ reverts on zero token address
    Round Management
      ✔ owner opens a round and emits RoundOpened
      ✔ non-owner cannot open round
      ✔ opening a second round auto-closes the first
      ✔ explicit closeRound emits RoundClosed
      ✔ closeRound reverts when no round active
      ✔ reverts with ZeroPrice
      ✔ reverts with MaxBuyBelowMin
      ✔ preserves historical raised when same round reopened
    buyTokens - public round
      ✔ any address can buy and receives a vesting allocation
      ✔ totalAllocated increments correctly
      ✔ stacks multiple purchases into same vesting position
      ✔ reverts BelowMinBuy
      ✔ reverts ExceedsMaxBuy on second purchase
      ✔ reverts NoActiveRound when closed
      ✔ reverts RoundCapReached
      ✔ updates round raised amount
      ✔ reverts InsufficientVaultBalance when no free tokens remain (H-1 fix)
      ✔ reverts when paused
    buyTokens - whitelist (PRE_SEED / SEED)
      ✔ whitelisted address passes with valid proof
      ✔ reverts NotWhitelisted for unlisted address
      ✔ empty proof rejected for whitelist round
      ✔ tampered proof rejected
      ✔ second whitelisted address (bob) also passes
    Vesting
      ✔ claimableAmount is 0 before TGE
      ✔ claimableAmount is 0 during cliff
      ✔ tokens unlock after cliff ends
      ✔ ~50% unlocked halfway through linear period
      ✔ 100% claimable after vestingEnd
      ✔ claimVested transfers tokens and emits event
      ✔ claimVested increments totalClaimed
      ✔ progressive claims across time work correctly
      ✔ claimVested reverts before cliff
      ✔ claimVested reverts when TGE not set
      ✔ user with no allocation cannot claim
      ✔ NothingToClaim on immediate double-claim
      ✔ TGE can only be set once
      ✔ TGE cannot be in the past
      ✔ claimVested reverts when paused
    Full multi-round flow
      ✔ raised tracked independently per round
      ✔ vesting positions stack across rounds for same buyer
    C-1: recoverTokens cannot drain buyer obligations
      ✔ recoverableTokens() is zero when all vault tokens are allocated
      ✔ recoverTokens reverts when amount exceeds unsold balance
      ✔ owner can recover genuinely unsold tokens
      ✔ totalClaimed reduces locked amount after users claim
      ✔ recoverTokens reverts with ZeroAddress (M-3 fix)
    H-3: withdrawFunds blocked during active round
      ✔ reverts WithdrawRoundOpen when a round is live
      ✔ succeeds after round closes
      ✔ reverts NothingToWithdraw when balance is zero
      ✔ reverts ZeroAddress for to_ param
      ✔ non-owner cannot withdraw
    M-2: setTGE blocked while round active
      ✔ reverts TGERoundStillOpen when a round is active
      ✔ succeeds after round is closed
    Reentrancy guard
      ✔ vault deploys with nonReentrant on buyTokens and claimVested
    Pausable (L-4)
      ✔ only owner can pause
      ✔ pause blocks buyTokens
      ✔ unpause restores buyTokens
    receive() fallback
      ✔ reverts on direct ETH send
    Gas
    buyTokens gas: 141861
      ✔ buyTokens public round stays under 150k gas


  63 passing (2s)


63 passing (63 mocha)


```
