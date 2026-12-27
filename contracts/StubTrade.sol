// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

interface ICompanyList {
    function isCompany(address company) external view returns (bool);
}

interface ICompanyShares is IERC7984 {
    function authorisedShares() external view returns (uint64);
    function maxPrice() external view returns (uint64);
}

/// @title One holder sells some of their shares to one buyer, with every number sealed.
/// @notice The seller seals how many shares and the least they would take. The buyer can open the
/// count, never the least price, and seals one price. If it is high enough and both sides can
/// deliver, shares and money swap in the same transaction. If not, nothing moves.
/// @dev Public: the company, both wallets, the dates and that the buyer answered. Not public: the
/// count, both prices and whether the swap happened. This contract holds no money or shares
/// between transactions. The company's own rules still apply, so its owner must have admitted the buyer.
contract StubTrade is ZamaBscConfig, ReentrancyGuard {
    enum State {
        Open,
        Answered,
        Cancelled
    }

    struct Trade {
        address seller;
        address buyer;
        uint48 deadline;
        State state;
        /// @dev Seller and buyer can read it.
        euint64 shares;
        /// @dev Only the seller can read it.
        euint64 least;
        /// @dev Only the buyer can read it. On a yes the seller can work it out from `paid`.
        euint64 price;
        /// @dev Both can read these three.
        ebool done;
        euint64 moved;
        euint64 paid;
    }

    IERC7984 public immutable paymentToken;
    ICompanyList public immutable registry;
    mapping(address company => Trade[]) private _trades;

    event TradeOpened(address indexed company, uint256 indexed number, address indexed seller, address buyer, uint48 deadline);
    event TradeAnswered(address indexed company, uint256 indexed number);
    event TradeCancelled(address indexed company, uint256 indexed number);

    error NotACompany(address company);
    error NotHolder(address account);
    error NotSeller();
    error NotBuyer();
    error InvalidAddress();
    error InvalidDeadline();
    error TradeClosed();
    error OfferExpired();

    constructor(IERC7984 paymentToken_, ICompanyList registry_) {
        paymentToken = paymentToken_;
        registry = registry_;
    }

    /// @notice Offer some of your shares to one wallet. Make this contract an operator on the
    /// company first, or the buyer's answer will fail.
    /// @dev Both numbers share one proof. A count above the company's limit is sealed as zero.
    function open(
        address company,
        address buyer,
        uint48 deadline,
        externalEuint64 encryptedShares,
        externalEuint64 encryptedLeast,
        bytes calldata inputProof
    ) external returns (uint256 number) {
        if (!registry.isCompany(company)) revert NotACompany(company);
        if (!FHE.isInitialized(ICompanyShares(company).confidentialBalanceOf(msg.sender))) revert NotHolder(msg.sender);
        if (buyer == address(0) || buyer == msg.sender || buyer == company || buyer == address(this)) revert InvalidAddress();
        if (deadline <= block.timestamp || deadline > block.timestamp + 30 days) revert InvalidDeadline();

        euint64 shares = FHE.fromExternal(encryptedShares, inputProof);
        // Keeps shares times price inside 64 bits.
        shares = FHE.select(FHE.le(shares, ICompanyShares(company).authorisedShares()), shares, FHE.asEuint64(0));
        euint64 least = FHE.fromExternal(encryptedLeast, inputProof);

        number = _trades[company].length + 1;
        Trade storage trade = _trades[company].push();
        trade.seller = msg.sender;
        trade.buyer = buyer;
        trade.deadline = deadline;
        trade.shares = shares;
        trade.least = least;
        FHE.allowThis(shares);
        FHE.allow(shares, msg.sender);
        FHE.allow(shares, buyer);
        FHE.allowThis(least);
        FHE.allow(least, msg.sender);
        emit TradeOpened(company, number, msg.sender, buyer, deadline);
    }

    /// @notice Name one sealed price per share. Make this contract an operator on the payment token
    /// first. You pay the price you named, even if the seller would have taken less.
    /// @dev One answer only, so a buyer cannot creep upwards to find the least price. A low price, a
    /// short balance and a seller without the shares all end as a sealed no, never as a revert.
    function answer(address company, uint256 number, externalEuint64 encryptedPrice, bytes calldata inputProof) external nonReentrant {
        Trade storage trade = _open(company, number);
        if (msg.sender != trade.buyer) revert NotBuyer();
        if (block.timestamp > trade.deadline) revert OfferExpired();
        trade.state = State.Answered;

        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        price = FHE.select(FHE.le(price, ICompanyShares(company).maxPrice()), price, FHE.asEuint64(0));
        trade.price = price;
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);

        euint64 cost = FHE.mul(trade.shares, price);
        // A zero cost covers an unusable price, a zero price and a zero count.
        ebool agreed = FHE.and(FHE.ge(price, trade.least), FHE.gt(cost, 0));
        (euint64 moved, euint64 paid) = _swap(ICompanyShares(company), trade, cost, agreed);
        ebool done = FHE.gt(moved, 0);

        trade.done = done;
        trade.moved = moved;
        trade.paid = paid;
        FHE.allowThis(done);
        FHE.allow(done, msg.sender);
        FHE.allow(done, trade.seller);
        FHE.allowThis(moved);
        FHE.allow(moved, msg.sender);
        FHE.allow(moved, trade.seller);
        FHE.allowThis(paid);
        FHE.allow(paid, msg.sender);
        FHE.allow(paid, trade.seller);
        emit TradeAnswered(company, number);
    }

    /// @dev Takes the money, then the shares, then pays the seller or gives the money back. A token
    /// transfer moves the full amount or nothing, so neither side can end up half done.
    function _swap(
        ICompanyShares company,
        Trade storage trade,
        euint64 cost,
        ebool agreed
    ) private returns (euint64 moved, euint64 paid) {
        euint64 zero = FHE.asEuint64(0);
        euint64 held = FHE.select(agreed, cost, zero);
        FHE.allowTransient(held, address(paymentToken));
        held = paymentToken.confidentialTransferFrom(trade.buyer, address(this), held);

        moved = FHE.select(FHE.and(agreed, FHE.eq(held, cost)), trade.shares, zero);
        FHE.allowTransient(moved, address(company));
        moved = company.confidentialTransferFrom(trade.seller, trade.buyer, moved);

        paid = FHE.select(FHE.gt(moved, 0), held, zero);
        euint64 refund = FHE.sub(held, paid);
        FHE.allowTransient(paid, address(paymentToken));
        paymentToken.confidentialTransfer(trade.seller, paid);
        FHE.allowTransient(refund, address(paymentToken));
        paymentToken.confidentialTransfer(trade.buyer, refund);
    }

    /// @notice Take an offer back before the buyer answers.
    function cancel(address company, uint256 number) external {
        Trade storage trade = _open(company, number);
        if (msg.sender != trade.seller) revert NotSeller();
        trade.state = State.Cancelled;
        emit TradeCancelled(company, number);
    }

    function tradesOf(address company) external view returns (Trade[] memory) {
        return _trades[company];
    }

    function _open(address company, uint256 number) private view returns (Trade storage trade) {
        if (number == 0 || number > _trades[company].length) revert TradeClosed();
        trade = _trades[company][number - 1];
        if (trade.state != State.Open) revert TradeClosed();
    }
}
