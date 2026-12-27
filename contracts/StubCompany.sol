// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.28;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice Says whether an account has shown it is eligible to buy one company.
interface IEligibility {
    function isEligible(address company, address account) external view returns (bool);
}

/// @title One company's private cap table.
/// @notice Shares are an ERC-7984 token with zero decimals. Amounts are encrypted. Wallet
/// addresses, dates and the authorised share count are public.
contract StubCompany is ZamaBscConfig, ERC7984, ReentrancyGuard {
    enum Stage {
        None,
        Invited,
        Offered,
        Accepted
    }

    struct Certificate {
        address holder;
        uint48 issuedAt;
        euint64 shares;
    }

    /// @dev `subject` is a holder, or address(0) for the company's total issued shares.
    struct View {
        address viewer;
        address subject;
        address openedBy;
        uint48 openedAt;
        euint64 handle;
        string purpose;
    }

    /// @dev A yes or no about one balance on one date. Only the holder and the viewer can read
    /// `atLeast` and `answer`.
    struct Proof {
        address viewer;
        address holder;
        uint48 provenAt;
        euint64 atLeast;
        ebool answer;
        string purpose;
    }

    struct Bid {
        address buyer;
        bool placed;
        euint64 price;
        euint64 escrow;
        ebool funded;
    }

    /// @dev One sale. `buyer` is empty until a bid is accepted.
    struct Offer {
        Stage stage;
        address buyer;
        uint48 deadline;
        uint32 placed;
        uint32 paidCount;
        /// @dev The best funded bid: its price, its total and its place in the list, from 1.
        euint64 price;
        euint64 escrow;
        ebool funded;
        euint8 best;
        /// @dev Holders counted so far, and the encrypted shares of those the price satisfies.
        uint32 counted;
        euint64 willing;
        /// @dev 0 if the holders said no, or the place of the winning bid.
        euint8 result;
    }

    /// @dev The lowest price per share a holder will take. It counts for one sale only.
    struct Minimum {
        uint256 saleId;
        euint64 price;
    }

    uint256 public constant MAX_VIEW_SUBJECTS = 20;
    uint256 public constant MAX_HOLDERS = 200;
    /// @notice Most holders counted in one transaction, to stay inside Zama's compute limit.
    uint256 public constant MAX_COUNT = 20;

    /// @notice Most buyers that can bid against each other in one sale.
    uint256 public constant MAX_BUYERS = 5;

    IERC7984 public immutable paymentToken;
    IEligibility public immutable eligibility;
    uint64 public immutable authorisedShares;
    /// @notice Highest price per share for which `authorisedShares * price` still fits in 64 bits.
    uint64 public immutable maxPrice;

    address public owner;
    mapping(address account => bool) public admitted;
    /// @notice The last sale in which an account was paid out.
    mapping(address account => uint256 saleId) public paidInSale;
    uint256 public saleId;
    /// @notice When true, a buyer must prove they are eligible before bidding.
    bool public eligibleOnly;

    Offer private _offer;
    Bid[] private _bids;
    mapping(address holder => Minimum) private _minimums;
    /// @dev True only while `payHolder` moves shares to the buyer.
    bool private transient _settling;
    address[] private _holders;
    mapping(address account => bool) private _isHolder;
    Certificate[] private _certificates;
    View[] private _views;
    Proof[] private _proofs;

    event OwnerChanged(address indexed from, address indexed to);
    event Admitted(address indexed account, bool allowed);
    event CertificateIssued(uint256 indexed number, address indexed holder, euint64 shares);
    event ViewOpened(
        uint256 indexed id,
        address indexed viewer,
        address indexed subject,
        address openedBy,
        euint64 handle,
        string purpose
    );
    event EligibleOnly(bool required);
    event BuyerInvited(uint256 indexed saleId, address indexed buyer, uint48 deadline);
    event BidPlaced(uint256 indexed saleId, address indexed buyer, ebool funded);
    event BiddingClosed(uint256 indexed saleId, uint256 bids, ebool funded);
    event ShareProven(uint256 indexed number, address indexed viewer, address indexed holder, string purpose);
    event MinimumSealed(uint256 indexed saleId, address indexed holder);
    event HoldersCounted(uint256 indexed saleId, uint256 counted, uint256 total);
    event HoldersAnswered(uint256 indexed saleId, euint8 result);
    event OfferClosed(uint256 indexed saleId, address indexed closedBy);
    event OfferAccepted(uint256 indexed saleId, address indexed buyer);
    event HolderPaid(uint256 indexed saleId, address indexed holder, euint64 payout);
    event SaleSettled(uint256 indexed saleId, address indexed buyer);

    error NotOwner();
    error NotBuyer();
    error NotEligible();
    error AlreadyInvited(address account);
    error TooManyBuyers();
    error NotAdmitted(address account);
    error InvalidAddress();
    error InvalidAmount();
    error InvalidDeadline();
    error InvalidPurpose();
    error InvalidSubjects();
    error NothingToView(address subject);
    error NotYourRecord(address subject);
    error WrongStage(Stage stage);
    error SharesFrozen();
    error AlreadyHolder(address account);
    error NotHolder(address account);
    error AlreadyPaid(address account);
    error OfferExpired();
    error OfferStillOpen();
    error StillCounting();
    error HoldersDeclined();
    error TooManyHolders();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(
        address owner_,
        string memory name_,
        string memory symbol_,
        uint64 authorisedShares_,
        IERC7984 paymentToken_,
        IEligibility eligibility_
    ) ERC7984(name_, symbol_, "") {
        if (owner_ == address(0) || address(paymentToken_) == address(0)) revert InvalidAddress();
        if (authorisedShares_ == 0) revert InvalidAmount();
        owner = owner_;
        authorisedShares = authorisedShares_;
        maxPrice = type(uint64).max / authorisedShares_;
        paymentToken = paymentToken_;
        eligibility = eligibility_;
        emit OwnerChanged(address(0), owner_);
    }

    function decimals() public pure override returns (uint8) {
        return 0;
    }

    // ---------------------------------------------------------------- Shares

    /// @notice Choose whether a wallet may receive shares. Shares it already holds are untouched.
    function admit(address account, bool allowed) external onlyOwner {
        if (account == address(0) || account == address(this)) revert InvalidAddress();
        admitted[account] = allowed;
        emit Admitted(account, allowed);
    }

    /// @notice Issue a numbered certificate. If it would pass the authorised count, the
    /// certificate is recorded with an encrypted zero, which only its readers can tell.
    function issue(
        address holder,
        externalEuint64 encryptedShares,
        bytes calldata inputProof
    ) external onlyOwner nonReentrant returns (uint256 number) {
        euint64 requested = FHE.fromExternal(encryptedShares, inputProof);
        euint64 issued = confidentialTotalSupply();
        euint64 room = FHE.isInitialized(issued)
            ? FHE.sub(authorisedShares, issued)
            : FHE.asEuint64(authorisedShares);
        euint64 shares = _mint(holder, FHE.select(FHE.le(requested, room), requested, FHE.asEuint64(0)));

        number = _certificates.length + 1;
        _certificates.push(Certificate({holder: holder, issuedAt: uint48(block.timestamp), shares: shares}));
        emit CertificateIssued(number, holder, shares);
    }

    /// @dev Every share movement passes through here.
    function _update(address from, address to, euint64 amount) internal override returns (euint64 moved) {
        if (!_settling) {
            // From the first bid on, because every bid pays for the share count it saw.
            if (_offer.placed != 0) revert SharesFrozen();
            if (!admitted[to]) revert NotAdmitted(to);
            // An invited buyer who also held shares would be paying for their own.
            if (_bidOf(to) != 0) revert AlreadyInvited(to);
        }
        _addHolder(to);

        moved = super._update(from, to, amount);

        FHE.allow(moved, owner);
        FHE.allow(confidentialTotalSupply(), owner);
        FHE.allow(confidentialBalanceOf(to), owner);
        if (from != address(0)) FHE.allow(confidentialBalanceOf(from), owner);
    }

    function _addHolder(address account) private {
        if (_isHolder[account]) return;
        if (_holders.length >= MAX_HOLDERS) revert TooManyHolders();
        _isHolder[account] = true;
        _holders.push(account);
    }

    // ----------------------------------------------------------------- Views

    /// @notice Let `viewer` read current balances. The owner can open any balance and the total
    /// (address(0)). A holder can open their own. Every view is recorded here for good.
    /// @dev A view covers the balance as it is now. It does not follow later changes, and it
    /// cannot be taken back for this one.
    function openView(address viewer, address[] calldata subjects, string calldata purpose) external {
        if (viewer == address(0)) revert InvalidAddress();
        if (subjects.length == 0 || subjects.length > MAX_VIEW_SUBJECTS) revert InvalidSubjects();
        if (bytes(purpose).length == 0 || bytes(purpose).length > 140) revert InvalidPurpose();

        for (uint256 i; i < subjects.length; ++i) {
            address subject = subjects[i];
            if (msg.sender != owner && msg.sender != subject) revert NotYourRecord(subject);
            euint64 handle = subject == address(0) ? confidentialTotalSupply() : confidentialBalanceOf(subject);
            if (!FHE.isInitialized(handle)) revert NothingToView(subject);

            FHE.allow(handle, viewer);
            _views.push(
                View({
                    viewer: viewer,
                    subject: subject,
                    openedBy: msg.sender,
                    openedAt: uint48(block.timestamp),
                    handle: handle,
                    purpose: purpose
                })
            );
            emit ViewOpened(_views.length, viewer, subject, msg.sender, handle, purpose);
        }
    }

    /// @notice Tell `viewer` whether you hold at least a number of shares, without showing how many.
    /// Both the number asked about and the yes or no are encrypted, for you and the viewer only.
    /// @dev Only a holder can prove their own balance. The answer is about the balance now and does
    /// not follow later changes.
    function proveAtLeast(
        address viewer,
        externalEuint64 encryptedAtLeast,
        bytes calldata inputProof,
        string calldata purpose
    ) external {
        if (viewer == address(0) || viewer == msg.sender) revert InvalidAddress();
        if (!_isHolder[msg.sender]) revert NotHolder(msg.sender);
        if (bytes(purpose).length == 0 || bytes(purpose).length > 140) revert InvalidPurpose();

        euint64 atLeast = FHE.fromExternal(encryptedAtLeast, inputProof);
        ebool answer = FHE.ge(confidentialBalanceOf(msg.sender), atLeast);
        FHE.allowThis(atLeast);
        FHE.allowThis(answer);
        FHE.allow(atLeast, msg.sender);
        FHE.allow(atLeast, viewer);
        FHE.allow(answer, msg.sender);
        FHE.allow(answer, viewer);
        _proofs.push(
            Proof({
                viewer: viewer,
                holder: msg.sender,
                provenAt: uint48(block.timestamp),
                atLeast: atLeast,
                answer: answer,
                purpose: purpose
            })
        );
        emit ShareProven(_proofs.length, viewer, msg.sender, purpose);
    }

    // ------------------------------------------------------------------ Sale

    /// @notice Choose whether buyers must prove they are eligible. Fixed once a bid is in.
    function setEligibleOnly(bool required) external onlyOwner {
        if (_offer.placed != 0) revert WrongStage(_offer.stage);
        if (address(eligibility) == address(0)) revert InvalidAddress();
        eligibleOnly = required;
        emit EligibleOnly(required);
    }

    /// @notice Invite a buyer to bid for the whole company. Call it again to add up to five.
    /// @param deadline Set by the first invitation and shared by every bid. Later ones ignore it.
    function inviteBuyer(address buyer, uint48 deadline) external onlyOwner {
        if (_offer.stage != Stage.None && _offer.stage != Stage.Invited) revert WrongStage(_offer.stage);
        if (buyer == address(0) || buyer == address(this)) revert InvalidAddress();
        if (_isHolder[buyer] || buyer == owner) revert AlreadyHolder(buyer);
        if (_bidOf(buyer) != 0) revert AlreadyInvited(buyer);
        if (_bids.length == MAX_BUYERS) revert TooManyBuyers();
        if (_holders.length == 0) revert NotHolder(address(0));
        if (_offer.stage == Stage.None) {
            if (deadline <= block.timestamp || deadline > block.timestamp + 30 days) revert InvalidDeadline();
            saleId += 1;
            _offer.stage = Stage.Invited;
            _offer.deadline = deadline;
        }
        _bids.push().buyer = buyer;
        emit BuyerInvited(saleId, buyer, _offer.deadline);
    }

    /// @dev Place of a buyer's bid in the list, from 1, or 0.
    function _bidOf(address account) private view returns (uint256) {
        for (uint256 i; i < _bids.length; ++i) if (_bids[i].buyer == account) return i + 1;
        return 0;
    }

    /// @notice Seal the lowest price per share you will take in this sale. Only you can read it,
    /// not the owner and not the buyer. Set it again to change it, until an offer arrives.
    /// @dev Whether a holder has set one is public. A holder without one counts as a no.
    function sealMinimum(externalEuint64 encryptedPrice, bytes calldata inputProof) external {
        if (_offer.stage != Stage.Invited) revert WrongStage(_offer.stage);
        if (!_isHolder[msg.sender]) revert NotHolder(msg.sender);
        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);
        _minimums[msg.sender] = Minimum({saleId: saleId, price: price});
        emit MinimumSealed(saleId, msg.sender);
    }

    /// @notice Bid an encrypted price per share and escrow the full cost. The buyer must first make
    /// this contract an operator on the payment token. One bid each. Nobody else can read it, not
    /// even the owner, until bidding closes and only if it is the best one.
    /// @dev An unusable price or a short balance ends as `funded = false`, never as a revert.
    /// Bidding closes by itself when everyone invited has bid.
    function makeOffer(externalEuint64 encryptedPrice, bytes calldata inputProof) external nonReentrant {
        Offer storage offer = _offer;
        if (offer.stage != Stage.Invited) revert WrongStage(offer.stage);
        uint256 place = _bidOf(msg.sender);
        if (place == 0) revert NotBuyer();
        Bid storage bid = _bids[place - 1];
        if (bid.placed) revert AlreadyInvited(msg.sender);
        if (block.timestamp > offer.deadline) revert OfferExpired();
        if (eligibleOnly && !eligibility.isEligible(address(this), msg.sender)) revert NotEligible();
        bid.placed = true;
        offer.placed += 1;

        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        price = FHE.select(FHE.le(price, maxPrice), price, FHE.asEuint64(0));
        euint64 cost = FHE.mul(confidentialTotalSupply(), price);

        FHE.allowTransient(cost, address(paymentToken));
        euint64 escrow = paymentToken.confidentialTransferFrom(msg.sender, address(this), cost);
        // A zero cost covers an unusable price, a zero price and a company with no shares.
        ebool funded = FHE.and(FHE.eq(escrow, cost), FHE.gt(cost, 0));

        bid.price = price;
        bid.escrow = escrow;
        bid.funded = funded;
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);
        FHE.allowThis(escrow);
        FHE.allow(escrow, msg.sender);
        FHE.allowThis(funded);
        FHE.allow(funded, msg.sender);
        emit BidPlaced(saleId, msg.sender, funded);

        if (offer.placed == _bids.length) _closeBidding();
    }

    /// @notice Stop waiting for the invited buyers who have not bid.
    function closeBidding() external onlyOwner {
        if (_offer.stage != Stage.Invited || _offer.placed == 0) revert WrongStage(_offer.stage);
        _closeBidding();
    }

    /// @dev Picks the highest funded bid without opening any. The first of two equal bids wins.
    function _closeBidding() private {
        Offer storage offer = _offer;
        offer.stage = Stage.Offered;
        euint64 zero = FHE.asEuint64(0);
        euint64 price = zero;
        euint64 escrow = zero;
        euint8 best = FHE.asEuint8(0);
        for (uint256 i; i < _bids.length; ++i) {
            Bid storage bid = _bids[i];
            if (!bid.placed) continue;
            ebool better = FHE.and(bid.funded, FHE.gt(bid.price, price));
            price = FHE.select(better, bid.price, price);
            escrow = FHE.select(better, bid.escrow, escrow);
            best = FHE.select(better, FHE.asEuint8(uint8(i + 1)), best);
        }
        ebool funded = FHE.ne(best, 0);
        offer.price = price;
        offer.escrow = escrow;
        offer.best = best;
        offer.funded = funded;
        FHE.allowThis(price);
        FHE.allow(price, owner);
        FHE.allowThis(escrow);
        FHE.allow(escrow, owner);
        FHE.allowThis(best);
        FHE.allowThis(funded);
        FHE.makePubliclyDecryptable(funded);
        emit BiddingClosed(saleId, offer.placed, funded);
    }

    /// @notice Compare the offer with every holder's sealed minimum. Anyone can call it, and calls
    /// it again if more holders remain. The last call makes one answer public: 0 if the best bid is not
    /// funded or holders of more than half of all shares would not take it, or else which bid won.
    /// On a no, nobody learns which bid was the best.
    /// @dev Without the money there is always a no, so a price nobody pays for learns nothing.
    function countHolders() external {
        Offer storage offer = _offer;
        if (offer.stage != Stage.Offered) revert WrongStage(offer.stage);
        uint256 total = _holders.length;
        uint256 from = offer.counted;
        if (from == total) revert WrongStage(offer.stage);
        uint256 to = from + MAX_COUNT < total ? from + MAX_COUNT : total;

        euint64 willing = from == 0 ? FHE.asEuint64(0) : offer.willing;
        for (uint256 i = from; i < to; ++i) {
            address holder = _holders[i];
            Minimum storage minimum = _minimums[holder];
            if (minimum.saleId != saleId) continue;
            willing = FHE.add(
                willing,
                FHE.select(FHE.ge(offer.price, minimum.price), confidentialBalanceOf(holder), FHE.asEuint64(0))
            );
        }
        offer.willing = willing;
        offer.counted = uint32(to);
        FHE.allowThis(willing);
        emit HoldersCounted(saleId, to, total);

        if (to == total) {
            ebool majority = FHE.gt(willing, FHE.sub(confidentialTotalSupply(), willing));
            // An unfunded sale has best = 0, so it is a no whatever the holders want.
            euint8 result = FHE.select(majority, offer.best, FHE.asEuint8(0));
            offer.result = result;
            FHE.allowThis(result);
            FHE.makePubliclyDecryptable(result);
            emit HoldersAnswered(saleId, result);
        }
    }

    /// @notice End the sale without selling. The owner can do it any time before accepting, and any
    /// bidder once the deadline has passed. Every bid returns to its buyer.
    function closeOffer() external nonReentrant {
        Offer storage offer = _offer;
        if (offer.stage != Stage.Invited && offer.stage != Stage.Offered) revert WrongStage(offer.stage);
        if (msg.sender != owner) {
            uint256 place = _bidOf(msg.sender);
            if (place == 0 || !_bids[place - 1].placed) revert NotBuyer();
            if (block.timestamp <= offer.deadline) revert OfferStillOpen();
        }
        _refundAllBut(0);
        delete _offer;
        emit OfferClosed(saleId, msg.sender);
    }

    /// @dev Clears the bid list and returns every escrow except the one at `winner`, from 1.
    function _refundAllBut(uint256 winner) private {
        Bid[] memory bids_ = _bids;
        delete _bids;
        for (uint256 i; i < bids_.length; ++i) {
            if (!bids_[i].placed || i + 1 == winner) continue;
            FHE.allowTransient(bids_[i].escrow, address(paymentToken));
            paymentToken.confidentialTransfer(bids_[i].buyer, bids_[i].escrow);
        }
    }

    /// @notice Accept the winning bid for every holder, and return the others. Needs Zama's signed
    /// answer saying which bid holders of more than half of all shares would take.
    function acceptOffer(uint8 winner, bytes calldata decryptionProof) external onlyOwner nonReentrant {
        Offer storage offer = _offer;
        if (offer.stage != Stage.Offered) revert WrongStage(offer.stage);
        if (block.timestamp > offer.deadline) revert OfferExpired();
        if (offer.counted != _holders.length) revert StillCounting();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint8.unwrap(offer.result);
        FHE.checkSignatures(handles, abi.encode(winner), decryptionProof);
        if (winner == 0) revert HoldersDeclined();

        offer.stage = Stage.Accepted;
        offer.buyer = _bids[winner - 1].buyer;
        _refundAllBut(winner);
        emit OfferAccepted(saleId, offer.buyer);
    }

    /// @notice Pay one holder and move their shares to the buyer. Anyone can call it, and the
    /// money can only go to the holder. The last payment hands the company to the buyer.
    function payHolder(address holder) external nonReentrant {
        Offer storage offer = _offer;
        if (offer.stage != Stage.Accepted) revert WrongStage(offer.stage);
        if (!_isHolder[holder] || holder == offer.buyer) revert NotHolder(holder);
        if (paidInSale[holder] == saleId) revert AlreadyPaid(holder);
        paidInSale[holder] = saleId;
        offer.paidCount += 1;

        address buyer = offer.buyer;
        euint64 shares = confidentialBalanceOf(holder);
        euint64 payout = FHE.mul(shares, offer.price);
        _settling = true;
        _transfer(holder, buyer, shares);
        _settling = false;

        FHE.allow(offer.price, holder);
        FHE.allowTransient(payout, address(paymentToken));
        euint64 sent = paymentToken.confidentialTransfer(holder, payout);
        emit HolderPaid(saleId, holder, sent);

        // The buyer joined the holder list with the first payment.
        if (offer.paidCount == _holders.length - 1) _settle(buyer);
    }

    function _settle(address buyer) private {
        delete _offer;
        for (uint256 i; i < _holders.length; ++i) _isHolder[_holders[i]] = false;
        delete _holders;
        _isHolder[buyer] = true;
        _holders.push(buyer);
        admitted[buyer] = true;

        emit OwnerChanged(owner, buyer);
        owner = buyer;
        FHE.allow(confidentialTotalSupply(), buyer);
        emit SaleSettled(saleId, buyer);
    }

    // ----------------------------------------------------------------- Reads

    function currentOffer() external view returns (Offer memory) {
        return _offer;
    }

    function bids() external view returns (Bid[] memory) {
        return _bids;
    }

    /// @notice A holder's sealed minimum for the current sale, or zero if they have not set one.
    function minimumOf(address holder) external view returns (euint64) {
        Minimum storage minimum = _minimums[holder];
        return minimum.saleId == saleId ? minimum.price : euint64.wrap(0);
    }

    function holders() external view returns (address[] memory) {
        return _holders;
    }

    function certificates() external view returns (Certificate[] memory) {
        return _certificates;
    }

    function proofs() external view returns (Proof[] memory) {
        return _proofs;
    }

    function views() external view returns (View[] memory) {
        return _views;
    }
}
