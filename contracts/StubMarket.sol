// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ICompanyList, ICompanyShares} from "./StubTrade.sol";

/// @title A marketplace for company shares with sealed prices.
/// @notice A holder lists some shares and seals the least they would take. Anyone can send a sealed
/// offer with the money locked in. The seller can read an offer only if it meets their least price.
/// @dev Public: the company, the seller, how many shares are listed, who made an offer, and which
/// offer was accepted. Not public: the least price, every offer's price and money, and whether the
/// accepted swap delivered. A listing is a claim: the seller's balance is sealed, so a seller
/// without the shares ends as a sealed no and the buyer gets the money back.
contract StubMarket is ZamaBscConfig, ReentrancyGuard {
    enum ListingState {
        Open,
        Sold,
        Cancelled
    }
    enum OfferState {
        Waiting,
        Accepted,
        Returned
    }

    struct Listing {
        address company;
        address seller;
        uint64 shares;
        uint48 deadline;
        ListingState state;
        /// @dev Only the seller can read it.
        euint64 least;
    }

    struct Offer {
        address buyer;
        uint48 madeAt;
        OfferState state;
        /// @dev Only the buyer can read it.
        euint64 price;
        /// @dev The seller can read it: the price, or zero if it is below the least or not paid for.
        euint64 shown;
        /// @dev The money held here for this offer. Only the buyer can read it.
        euint64 held;
        /// @dev Both can read these, set when the offer is accepted.
        euint64 moved;
        euint64 paid;
    }

    /// @dev Waiting at the same time on one listing.
    uint256 public constant MAX_OFFERS = 20;
    IERC7984 public immutable paymentToken;
    ICompanyList public immutable registry;
    Listing[] private _listings;
    mapping(uint256 id => Offer[]) private _offers;

    event Listed(uint256 indexed id, address indexed company, address indexed seller, uint64 shares, uint48 deadline);
    event ListingCancelled(uint256 indexed id);
    event OfferMade(uint256 indexed id, uint256 indexed number, address indexed buyer);
    event OfferAccepted(uint256 indexed id, uint256 indexed number, address indexed buyer);
    event OfferReturned(uint256 indexed id, uint256 indexed number, address indexed buyer);

    error NotACompany(address company);
    error NotHolder(address account);
    error NotSeller();
    error NotBuyer();
    error InvalidShares();
    error InvalidDeadline();
    error ListingClosed();
    error ListingExpired();
    error OfferClosed();
    error AlreadyOffered();
    error TooManyOffers();

    constructor(IERC7984 paymentToken_, ICompanyList registry_) {
        paymentToken = paymentToken_;
        registry = registry_;
    }

    /// @notice List some of your shares. Make this contract an operator on the company first, or
    /// accepting an offer will fail.
    function list(
        address company,
        uint64 shares,
        uint48 deadline,
        externalEuint64 encryptedLeast,
        bytes calldata inputProof
    ) external returns (uint256 id) {
        if (!registry.isCompany(company)) revert NotACompany(company);
        if (!FHE.isInitialized(ICompanyShares(company).confidentialBalanceOf(msg.sender))) revert NotHolder(msg.sender);
        // Keeps shares times price inside 64 bits.
        if (shares == 0 || shares > ICompanyShares(company).authorisedShares()) revert InvalidShares();
        if (deadline <= block.timestamp || deadline > block.timestamp + 30 days) revert InvalidDeadline();

        euint64 least = FHE.fromExternal(encryptedLeast, inputProof);
        FHE.allowThis(least);
        FHE.allow(least, msg.sender);
        id = _listings.length;
        _listings.push(Listing(company, msg.sender, shares, deadline, ListingState.Open, least));
        emit Listed(id, company, msg.sender, shares, deadline);
    }

    /// @notice Offer one sealed price per share for the whole listing. Make this contract an operator
    /// on the payment token first. The money is held here until the offer is accepted or taken back.
    /// @dev The buyer is never told whether the price met the least, so sending another offer does not
    /// help them find it. A price that cannot be paid for is held as zero and shown as zero.
    function offer(uint256 id, externalEuint64 encryptedPrice, bytes calldata inputProof) external nonReentrant returns (uint256 number) {
        Listing storage listing = _openListing(id);
        if (block.timestamp > listing.deadline) revert ListingExpired();
        if (msg.sender == listing.seller) revert NotBuyer();
        number = _checkRoom(_offers[id]);

        euint64 zero = FHE.asEuint64(0);
        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        price = FHE.select(FHE.le(price, ICompanyShares(listing.company).maxPrice()), price, zero);
        euint64 cost = FHE.mul(price, listing.shares);
        FHE.allowTransient(cost, address(paymentToken));
        // A transfer moves the full amount or nothing.
        euint64 held = paymentToken.confidentialTransferFrom(msg.sender, address(this), cost);
        ebool good = FHE.and(FHE.ge(price, listing.least), FHE.gt(held, 0));
        euint64 shown = FHE.select(good, price, zero);

        Offer storage made = _offers[id].push();
        made.buyer = msg.sender;
        made.madeAt = uint48(block.timestamp);
        made.price = price;
        made.shown = shown;
        made.held = held;
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);
        FHE.allowThis(shown);
        FHE.allow(shown, listing.seller);
        FHE.allowThis(held);
        FHE.allow(held, msg.sender);
        emit OfferMade(id, number, msg.sender);
    }

    /// @notice Sell the listed shares to one of the buyers. The company must have admitted them.
    /// @dev An offer shown as zero cannot take the shares, even if it is accepted by mistake.
    function accept(uint256 id, uint256 number) external nonReentrant {
        Listing storage listing = _openListing(id);
        if (msg.sender != listing.seller) revert NotSeller();
        if (block.timestamp > listing.deadline) revert ListingExpired();
        Offer storage chosen = _waiting(id, number);
        listing.state = ListingState.Sold;
        chosen.state = OfferState.Accepted;

        euint64 zero = FHE.asEuint64(0);
        euint64 moved = FHE.select(FHE.gt(chosen.shown, 0), FHE.asEuint64(listing.shares), zero);
        FHE.allowTransient(moved, listing.company);
        moved = ICompanyShares(listing.company).confidentialTransferFrom(msg.sender, chosen.buyer, moved);

        euint64 paid = FHE.select(FHE.gt(moved, 0), chosen.held, zero);
        euint64 refund = FHE.sub(chosen.held, paid);
        chosen.held = zero;
        chosen.moved = moved;
        chosen.paid = paid;
        FHE.allowThis(zero);
        _share(moved, msg.sender, chosen.buyer);
        _share(paid, msg.sender, chosen.buyer);
        _send(msg.sender, paid);
        _send(chosen.buyer, refund);
        emit OfferAccepted(id, number, chosen.buyer);
    }

    /// @notice Give a waiting offer's money back. The buyer can do this at any time, even after the
    /// listing closes. The seller can do it to decline.
    function takeBack(uint256 id, uint256 number) external nonReentrant {
        Offer storage made = _waiting(id, number);
        if (msg.sender != made.buyer && msg.sender != _listings[id].seller) revert NotBuyer();
        made.state = OfferState.Returned;
        _send(made.buyer, made.held);
        emit OfferReturned(id, number, made.buyer);
    }

    /// @notice Stop selling. Buyers can still take their money back.
    function cancel(uint256 id) external {
        Listing storage listing = _openListing(id);
        if (msg.sender != listing.seller) revert NotSeller();
        listing.state = ListingState.Cancelled;
        emit ListingCancelled(id);
    }

    // ----------------------------------------------------------------- Reads

    function count() external view returns (uint256) {
        return _listings.length;
    }

    /// @notice Listings from `start`, with their offers. Ask in pages.
    function page(uint256 start, uint256 size) external view returns (Listing[] memory found, Offer[][] memory offers) {
        uint256 total = _listings.length;
        uint256 end = start + size > total ? total : start + size;
        uint256 n = end > start ? end - start : 0;
        found = new Listing[](n);
        offers = new Offer[][](n);
        for (uint256 i; i < n; ++i) {
            found[i] = _listings[start + i];
            offers[i] = _offers[start + i];
        }
    }

    // ----------------------------------------------------------------- Helpers

    function _checkRoom(Offer[] storage offers) private view returns (uint256 number) {
        number = offers.length;
        uint256 waiting;
        for (uint256 i; i < number; ++i) {
            if (offers[i].state != OfferState.Waiting) continue;
            if (offers[i].buyer == msg.sender) revert AlreadyOffered();
            if (++waiting == MAX_OFFERS) revert TooManyOffers();
        }
    }

    function _share(euint64 value, address seller, address buyer) private {
        FHE.allowThis(value);
        FHE.allow(value, seller);
        FHE.allow(value, buyer);
    }

    function _send(address to, euint64 amount) private {
        FHE.allowTransient(amount, address(paymentToken));
        paymentToken.confidentialTransfer(to, amount);
    }

    function _openListing(uint256 id) private view returns (Listing storage listing) {
        if (id >= _listings.length) revert ListingClosed();
        listing = _listings[id];
        if (listing.state != ListingState.Open) revert ListingClosed();
    }

    function _waiting(uint256 id, uint256 number) private view returns (Offer storage made) {
        if (id >= _listings.length || number >= _offers[id].length) revert OfferClosed();
        made = _offers[id][number];
        if (made.state != OfferState.Waiting) revert OfferClosed();
    }
}
