// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IEligibility, StubCompany} from "./StubCompany.sol";

/// @title Creates companies and lists them by founder.
contract StubRegistry {
    IERC7984 public immutable paymentToken;
    IEligibility public immutable eligibility;
    mapping(address company => bool) public isCompany;
    mapping(address founder => address[]) private _companies;

    event CompanyCreated(address indexed company, address indexed founder, string name);

    constructor(IERC7984 paymentToken_, IEligibility eligibility_) {
        paymentToken = paymentToken_;
        eligibility = eligibility_;
    }

    function create(string calldata name, string calldata symbol, uint64 authorisedShares) external returns (address) {
        address company = address(
            new StubCompany(msg.sender, name, symbol, authorisedShares, paymentToken, eligibility)
        );
        isCompany[company] = true;
        _companies[msg.sender].push(company);
        emit CompanyCreated(company, msg.sender, name);
        return company;
    }

    function companiesOf(address founder) external view returns (address[] memory) {
        return _companies[founder];
    }
}
