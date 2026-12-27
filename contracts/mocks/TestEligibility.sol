// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

/// @dev Local tests only. Stands in for the zero-knowledge check.
contract TestEligibility {
    mapping(address company => mapping(address account => bool)) public isEligible;

    function set(address company, address account, bool eligible) external {
        isEligible[company][account] = eligible;
    }
}
