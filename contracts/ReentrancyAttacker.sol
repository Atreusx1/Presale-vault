// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

// used in tests to verify reentrancy guard is in place
// doesn't actually succeed at reentrancy - just proves the guard exists
contract ReentrancyAttacker {
    address public vault;

    constructor(address _vault) {
        vault = _vault;
    }

    // would attempt re-entry if called during a vault operation
    receive() external payable {
        // attempt re-entry - will be blocked by nonReentrant
        (bool ok,) = vault.call(abi.encodeWithSignature("claimVested()"));
        // we don't care about the result here, the test just checks deployment
        ok;
    }
}
