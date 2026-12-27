// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

import {ISemaphore} from "@semaphore-protocol/contracts/interfaces/ISemaphore.sol";
import {IEligibility} from "./StubCompany.sol";

/// @title A list of checked investors who can prove they are on it without saying which one they are.
/// @notice A checker adds one anonymous code per investor. A buyer later proves, with a Semaphore
/// zero-knowledge proof, that a code on the list is theirs. Nobody learns which code, not even the
/// checker.
/// @dev The proof hides one investor among everyone on the list, so a short list hides little.
contract StubEligibility is IEligibility {
    ISemaphore public immutable semaphore;
    uint256 public immutable groupId;
    /// @notice The only account that can add investors.
    address public immutable checker;

    mapping(address company => mapping(address account => bool)) public isEligible;
    mapping(uint256 nullifier => bool) public isUsed;
    uint256[] private _codes;

    event InvestorAdded(uint256 indexed number, uint256 code);
    event EligibilityProven(address indexed company, address indexed account);

    error NotChecker();
    error WrongWallet();
    error WrongCompany();
    error AlreadyUsed();
    error InvalidProof();

    constructor(ISemaphore semaphore_, address checker_) {
        semaphore = semaphore_;
        checker = checker_;
        groupId = semaphore_.createGroup();
    }

    /// @notice Add an investor the checker has checked. The list rejects a code it already has.
    function addInvestor(uint256 code) external {
        if (msg.sender != checker) revert NotChecker();
        semaphore.addMember(groupId, code);
        _codes.push(code);
        emit InvestorAdded(_codes.length, code);
    }

    /// @notice Prove that the caller is a checked investor, for one company.
    /// @dev The wallet is the proof's message and the company its scope, so a copied proof is no use
    /// to anyone else, and one investor can clear one wallet per company. This reads
    /// `verifyProof` and keeps its own used list: `validateProof` is open to anyone, who could use up
    /// a buyer's proof before the buyer does.
    function prove(address company, ISemaphore.SemaphoreProof calldata proof) external {
        if (proof.message != uint160(msg.sender)) revert WrongWallet();
        if (proof.scope != uint160(company)) revert WrongCompany();
        if (isUsed[proof.nullifier]) revert AlreadyUsed();
        if (!semaphore.verifyProof(groupId, proof)) revert InvalidProof();
        isUsed[proof.nullifier] = true;
        isEligible[company][msg.sender] = true;
        emit EligibilityProven(company, msg.sender);
    }

    /// @notice Every code on the list, in order, which a buyer needs to build a proof.
    function codes() external view returns (uint256[] memory) {
        return _codes;
    }
}
