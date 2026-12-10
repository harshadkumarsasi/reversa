// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC3009} from "./Checkout.sol";

/// @title Reversa
/// @notice Merchant checkout with a hold window and a limited refund agent.
///         Customers pay in tUSD8. The money stays in this contract until the order's
///         `releaseAt`. Before then the merchant (owner) or a limited agent key can refund,
///         and a refund ALWAYS goes back to the original payer. After `releaseAt` anyone can
///         settle the order, which pays the merchant (minus a capped fee).
/// @dev See SPEC.md. Single merchant per deployment. The contract never knows prices:
///      the app must check that the paid amount matches what it expects.
contract Reversa is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------

    struct Order {
        address payer;
        uint256 amount; // total paid
        uint256 refunded; // cumulative refunds
        uint64 paidAt;
        uint64 releaseAt; // paidAt + holdSeconds at payment time
        bool settled;
    }

    enum Status {
        None,
        Held,
        PartiallyRefunded,
        Refunded,
        Settled
    }

    // ------------------------------------------------------------------
    // Constants
    // ------------------------------------------------------------------

    uint16 public constant MAX_FEE_BPS = 500; // 5%
    uint32 public constant MIN_HOLD_SECONDS = 60;
    uint32 public constant MAX_HOLD_SECONDS = 30 days;
    uint256 public constant BUDGET_WINDOW = 24 hours;

    // previewRefund codes. Stable: the app and the agent map these to plain-language messages.
    uint8 public constant OK = 0;
    uint8 public constant CODE_NOT_AUTHORIZED = 1;
    uint8 public constant CODE_AGENT_NOT_SET = 2;
    uint8 public constant CODE_AGENT_EXPIRED = 3;
    uint8 public constant CODE_PAUSED = 4;
    uint8 public constant CODE_ORDER_NOT_FOUND = 5;
    uint8 public constant CODE_ALREADY_SETTLED = 6;
    uint8 public constant CODE_HOLD_WINDOW_CLOSED = 7;
    uint8 public constant CODE_ZERO_AMOUNT = 8;
    uint8 public constant CODE_REFUND_EXCEEDS_PAID = 9;
    uint8 public constant CODE_PER_REFUND_CAP_EXCEEDED = 10;
    uint8 public constant CODE_DAILY_BUDGET_EXCEEDED = 11;
    uint8 public constant CODE_TOTAL_BUDGET_EXCEEDED = 12;

    // ------------------------------------------------------------------
    // Config
    // ------------------------------------------------------------------

    IERC20 public immutable token;
    address public immutable owner;

    address public payout;
    uint32 public holdSeconds;
    uint16 public feeBps;
    address public feeRecipient;
    bool public paused;

    // Agent config. `agent` is kept after revocation (for the record); `agentActive` is the switch.
    address public agent;
    bool public agentActive;
    uint64 public agentExpiry;
    uint256 public perRefundMax;
    uint256 public dailyBudget;
    uint256 public windowStart;
    uint256 public windowSpent;
    // Lifetime cap for the current agent config. `setAgent` resets `totalSpent` to 0.
    uint256 public totalBudget;
    uint256 public totalSpent;

    mapping(bytes32 orderKey => Order) private _orders;

    // ------------------------------------------------------------------
    // Events
    // ------------------------------------------------------------------

    event Paid(bytes32 indexed orderKey, bytes32 orderId, address indexed payer, uint256 amount);
    event Refunded(
        bytes32 indexed orderKey, address indexed payer, uint256 amount, uint8 reason, address indexed by
    );
    event Settled(bytes32 indexed orderKey, uint256 toMerchant, uint256 fee);
    event AgentSet(
        address indexed agent, uint64 expiry, uint256 perRefundMax, uint256 dailyBudget, uint256 totalBudget
    );
    event AgentRevoked(address indexed agent);
    /// @notice Full snapshot of the owner-changeable config after any change.
    event ConfigChanged(address payout, uint32 holdSeconds, uint16 feeBps, address feeRecipient);
    event PausedSet(bool paused);

    // ------------------------------------------------------------------
    // Errors
    // ------------------------------------------------------------------

    // Refund errors, one per previewRefund code (1..12).
    error NotAuthorized();
    error AgentNotSet();
    error AgentExpired();
    error Paused();
    error OrderNotFound();
    error AlreadySettled();
    error HoldWindowClosed();
    error ZeroAmount();
    error RefundExceedsPaid();
    error PerRefundCapExceeded();
    error DailyBudgetExceeded();
    error TotalBudgetExceeded();

    // Other errors.
    error ZeroAddress();
    error FeeTooHigh();
    error InvalidHoldSeconds();
    error AlreadyPaid();
    error HoldWindowOpen();
    error NothingToSettle();
    /// @dev Payout or fee recipient set to this contract: settled money would be locked for good.
    error SelfRecipient();

    // ------------------------------------------------------------------
    // Constructor
    // ------------------------------------------------------------------

    constructor(
        IERC20 token_,
        address owner_,
        address payout_,
        uint32 holdSeconds_,
        uint16 feeBps_,
        address feeRecipient_
    ) {
        if (address(token_) == address(0) || owner_ == address(0)) revert ZeroAddress();
        if (payout_ == address(0) || feeRecipient_ == address(0)) revert ZeroAddress();
        if (payout_ == address(this) || feeRecipient_ == address(this)) revert SelfRecipient();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        _checkHoldSeconds(holdSeconds_);

        token = token_;
        owner = owner_;
        payout = payout_;
        holdSeconds = holdSeconds_;
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;
        emit ConfigChanged(payout_, holdSeconds_, feeBps_, feeRecipient_);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotAuthorized();
        _;
    }

    // ------------------------------------------------------------------
    // Payments (blocked while paused)
    // ------------------------------------------------------------------

    /// @notice Pay for `orderId` with tUSD8 you have approved to this contract.
    function pay(bytes32 orderId, uint256 amount) external nonReentrant {
        _record(orderId, msg.sender, amount);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Pay with an EIP-3009 `ReceiveWithAuthorization` signed by `payer`. Anyone may submit it.
    /// @dev The signed nonce must be `authNonce(payer, orderId)` and the signed `to` must be this
    ///      contract. That binds the signature to one (contract, payer, orderId): it cannot pay a
    ///      different order or deployment and cannot be replayed (the token marks the nonce used,
    ///      and the order exists).
    function payWithAuthorization(
        bytes32 orderId,
        address payer,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        bytes32 nonce = authNonce(payer, orderId);
        _record(orderId, payer, amount);
        IERC3009(address(token)).receiveWithAuthorization(
            payer, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
    }

    // ------------------------------------------------------------------
    // Refund
    // ------------------------------------------------------------------

    /// @notice Refund `amount` of an order. The money always goes to the order's payer.
    /// @dev All checks live in `_refundCode`, shared with `previewRefund`, so the preview can never
    ///      disagree with the real call.
    function refund(bytes32 orderKey, uint256 amount, uint8 reason) external nonReentrant {
        uint8 code = _refundCode(msg.sender, orderKey, amount);
        if (code != OK) _revertWithCode(code);

        if (msg.sender != owner) {
            // Caller is the active agent (checked above). Count the spend against its window.
            if (_windowExpired()) {
                windowStart = block.timestamp;
                windowSpent = 0;
            }
            windowSpent += amount;
            totalSpent += amount;
        }

        Order storage o = _orders[orderKey];
        o.refunded += amount;
        address payer = o.payer;
        emit Refunded(orderKey, payer, amount, reason, msg.sender);
        token.safeTransfer(payer, amount);
    }

    // ------------------------------------------------------------------
    // Settle
    // ------------------------------------------------------------------

    /// @notice Pay out a matured order to the merchant. Anyone may call it once the hold window ends.
    function settle(bytes32 orderKey) external nonReentrant {
        Order storage o = _orders[orderKey];
        if (o.payer == address(0)) revert OrderNotFound();
        if (o.settled) revert AlreadySettled();
        if (block.timestamp < o.releaseAt) revert HoldWindowOpen();
        uint256 net = o.amount - o.refunded;
        if (net == 0) revert NothingToSettle();

        uint256 fee = (net * feeBps) / 10_000;
        uint256 toMerchant = net - fee;
        o.settled = true;
        emit Settled(orderKey, toMerchant, fee);

        token.safeTransfer(payout, toMerchant);
        if (fee > 0) token.safeTransfer(feeRecipient, fee);
    }

    // ------------------------------------------------------------------
    // Owner functions
    // ------------------------------------------------------------------

    /// @notice Set (or replace) the refund agent and its limits. Starts a fresh 24h budget window
    ///         and a fresh lifetime budget (`totalSpent = 0`).
    function setAgent(
        address agent_,
        uint64 expiry,
        uint256 perRefundMax_,
        uint256 dailyBudget_,
        uint256 totalBudget_
    ) external onlyOwner {
        if (agent_ == address(0)) revert ZeroAddress();
        agent = agent_;
        agentActive = true;
        agentExpiry = expiry;
        perRefundMax = perRefundMax_;
        dailyBudget = dailyBudget_;
        windowStart = block.timestamp;
        windowSpent = 0;
        totalBudget = totalBudget_;
        totalSpent = 0;
        emit AgentSet(agent_, expiry, perRefundMax_, dailyBudget_, totalBudget_);
    }

    /// @notice Switch the agent off immediately.
    function revokeAgent() external onlyOwner {
        agentActive = false;
        emit AgentRevoked(agent);
    }

    /// @notice Applies to new orders only; existing orders keep their `releaseAt`.
    function setHoldSeconds(uint32 holdSeconds_) external onlyOwner {
        _checkHoldSeconds(holdSeconds_);
        holdSeconds = holdSeconds_;
        _emitConfig();
    }

    function setFee(uint16 bps, address recipient) external onlyOwner {
        if (bps > MAX_FEE_BPS) revert FeeTooHigh();
        if (recipient == address(0)) revert ZeroAddress();
        if (recipient == address(this)) revert SelfRecipient();
        feeBps = bps;
        feeRecipient = recipient;
        _emitConfig();
    }

    function setPayout(address payout_) external onlyOwner {
        if (payout_ == address(0)) revert ZeroAddress();
        if (payout_ == address(this)) revert SelfRecipient();
        payout = payout_;
        _emitConfig();
    }

    /// @notice Blocks payments and agent refunds. Owner refunds and settlement still work.
    function pause() external onlyOwner {
        paused = true;
        emit PausedSet(true);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit PausedSet(false);
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    function orderKeyOf(address payer, bytes32 orderId) public pure returns (bytes32) {
        return keccak256(abi.encode(payer, orderId));
    }

    /// @notice The EIP-3009 nonce `payer` must sign to pay `orderId` through this contract.
    function authNonce(address payer, bytes32 orderId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), payer, orderId));
    }

    function orderOf(bytes32 orderKey) external view returns (Order memory) {
        return _orders[orderKey];
    }

    function statusOf(bytes32 orderKey) external view returns (Status) {
        Order storage o = _orders[orderKey];
        if (o.payer == address(0)) return Status.None;
        if (o.settled) return Status.Settled;
        if (o.refunded == o.amount) return Status.Refunded;
        if (o.refunded > 0) return Status.PartiallyRefunded;
        return Status.Held;
    }

    /// @notice What the agent could still refund right now: the smaller of what is left in the
    ///         current 24h window and what is left of its lifetime budget.
    function agentBudgetRemaining() external view returns (uint256) {
        uint256 daily = _dailyRemaining();
        uint256 total = _totalRemaining();
        return daily < total ? daily : total;
    }

    /// @notice Dry run of `refund` for `caller`. Returns 0 if it would succeed, else the error code.
    function previewRefund(address caller, bytes32 orderKey, uint256 amount) external view returns (uint8) {
        return _refundCode(caller, orderKey, amount);
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    function _record(bytes32 orderId, address payer, uint256 amount) private returns (bytes32 key) {
        if (paused) revert Paused();
        if (payer == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        key = orderKeyOf(payer, orderId);
        if (_orders[key].payer != address(0)) revert AlreadyPaid();

        uint64 nowTs = uint64(block.timestamp);
        _orders[key] = Order({
            payer: payer,
            amount: amount,
            refunded: 0,
            paidAt: nowTs,
            releaseAt: nowTs + holdSeconds,
            settled: false
        });
        emit Paid(key, orderId, payer, amount);
    }

    /// @dev The refund rules, in the exact order of SPEC.md §3 (+ §11 code 12). Returns the first failing code.
    function _refundCode(address caller, bytes32 orderKey, uint256 amount) private view returns (uint8) {
        bool isOwner = caller == owner;
        bool isAgent = !isOwner && caller == agent && agent != address(0);

        // 1-4: who is calling.
        if (!isOwner && !isAgent) return CODE_NOT_AUTHORIZED;
        if (isAgent) {
            if (!agentActive) return CODE_AGENT_NOT_SET;
            if (block.timestamp >= agentExpiry) return CODE_AGENT_EXPIRED;
            if (paused) return CODE_PAUSED;
        }

        // 5-9: the order and the amount.
        Order storage o = _orders[orderKey];
        if (o.payer == address(0)) return CODE_ORDER_NOT_FOUND;
        if (o.settled) return CODE_ALREADY_SETTLED;
        if (block.timestamp >= o.releaseAt) return CODE_HOLD_WINDOW_CLOSED;
        if (amount == 0) return CODE_ZERO_AMOUNT;
        if (amount > o.amount - o.refunded) return CODE_REFUND_EXCEEDS_PAID;

        // 10-12: agent limits (the owner is exempt).
        if (isAgent) {
            if (amount > perRefundMax) return CODE_PER_REFUND_CAP_EXCEEDED;
            if (amount > _dailyRemaining()) return CODE_DAILY_BUDGET_EXCEEDED;
            if (amount > _totalRemaining()) return CODE_TOTAL_BUDGET_EXCEEDED;
        }
        return OK;
    }

    function _revertWithCode(uint8 code) private pure {
        if (code == CODE_NOT_AUTHORIZED) revert NotAuthorized();
        if (code == CODE_AGENT_NOT_SET) revert AgentNotSet();
        if (code == CODE_AGENT_EXPIRED) revert AgentExpired();
        if (code == CODE_PAUSED) revert Paused();
        if (code == CODE_ORDER_NOT_FOUND) revert OrderNotFound();
        if (code == CODE_ALREADY_SETTLED) revert AlreadySettled();
        if (code == CODE_HOLD_WINDOW_CLOSED) revert HoldWindowClosed();
        if (code == CODE_ZERO_AMOUNT) revert ZeroAmount();
        if (code == CODE_REFUND_EXCEEDS_PAID) revert RefundExceedsPaid();
        if (code == CODE_PER_REFUND_CAP_EXCEEDED) revert PerRefundCapExceeded();
        if (code == CODE_DAILY_BUDGET_EXCEEDED) revert DailyBudgetExceeded();
        revert TotalBudgetExceeded();
    }

    function _dailyRemaining() private view returns (uint256) {
        if (_windowExpired()) return dailyBudget;
        if (windowSpent >= dailyBudget) return 0;
        return dailyBudget - windowSpent;
    }

    function _totalRemaining() private view returns (uint256) {
        if (totalSpent >= totalBudget) return 0;
        return totalBudget - totalSpent;
    }

    function _windowExpired() private view returns (bool) {
        return block.timestamp >= windowStart + BUDGET_WINDOW;
    }

    function _checkHoldSeconds(uint32 s) private pure {
        if (s < MIN_HOLD_SECONDS || s > MAX_HOLD_SECONDS) revert InvalidHoldSeconds();
    }

    function _emitConfig() private {
        emit ConfigChanged(payout, holdSeconds, feeBps, feeRecipient);
    }
}
