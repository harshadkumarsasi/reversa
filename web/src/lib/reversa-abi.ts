import { parseAbi, parseAbiItem } from "viem";

/**
 * ABI of contracts/src/Reversa.sol (the parts the web app uses).
 * Order of the tuple returned by `orderOf` follows the Solidity struct.
 */
export const reversaAbi = parseAbi([
  // config
  "function token() view returns (address)",
  "function owner() view returns (address)",
  "function payout() view returns (address)",
  "function holdSeconds() view returns (uint32)",
  "function feeBps() view returns (uint16)",
  "function feeRecipient() view returns (address)",
  "function paused() view returns (bool)",
  // agent
  "function agent() view returns (address)",
  "function agentActive() view returns (bool)",
  "function agentExpiry() view returns (uint64)",
  "function perRefundMax() view returns (uint256)",
  "function dailyBudget() view returns (uint256)",
  "function totalBudget() view returns (uint256)",
  "function totalSpent() view returns (uint256)",
  "function windowStart() view returns (uint256)",
  "function windowSpent() view returns (uint256)",
  "function agentBudgetRemaining() view returns (uint256)",
  // payments
  "function pay(bytes32 orderId, uint256 amount)",
  "function payWithAuthorization(bytes32 orderId, address payer, uint256 amount, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s)",
  // refunds and settlement
  "function refund(bytes32 orderKey, uint256 amount, uint8 reason)",
  "function settle(bytes32 orderKey)",
  "function previewRefund(address caller, bytes32 orderKey, uint256 amount) view returns (uint8)",
  // owner
  "function revokeAgent()",
  // views
  "function orderKeyOf(address payer, bytes32 orderId) pure returns (bytes32)",
  "function authNonce(address payer, bytes32 orderId) view returns (bytes32)",
  "function orderOf(bytes32 orderKey) view returns ((address payer, uint256 amount, uint256 refunded, uint64 paidAt, uint64 releaseAt, bool settled))",
  "function statusOf(bytes32 orderKey) view returns (uint8)",
  // events
  "event Paid(bytes32 indexed orderKey, bytes32 orderId, address indexed payer, uint256 amount)",
  "event Refunded(bytes32 indexed orderKey, address indexed payer, uint256 amount, uint8 reason, address indexed by)",
  "event Settled(bytes32 indexed orderKey, uint256 toMerchant, uint256 fee)",
  "event AgentSet(address indexed agent, uint64 expiry, uint256 perRefundMax, uint256 dailyBudget, uint256 totalBudget)",
  "event AgentRevoked(address indexed agent)",
  "event ConfigChanged(address payout, uint32 holdSeconds, uint16 feeBps, address feeRecipient)",
  "event PausedSet(bool paused)",
  // custom errors: refund errors (previewRefund codes 1..12)
  "error NotAuthorized()",
  "error AgentNotSet()",
  "error AgentExpired()",
  "error Paused()",
  "error OrderNotFound()",
  "error AlreadySettled()",
  "error HoldWindowClosed()",
  "error ZeroAmount()",
  "error RefundExceedsPaid()",
  "error PerRefundCapExceeded()",
  "error DailyBudgetExceeded()",
  "error TotalBudgetExceeded()",
  // custom errors: everything else
  "error ZeroAddress()",
  "error FeeTooHigh()",
  "error InvalidHoldSeconds()",
  "error AlreadyPaid()",
  "error HoldWindowOpen()",
  "error NothingToSettle()",
  "error SelfRecipient()",
]);

/** Order status as returned by `statusOf` (enum Status in Reversa.sol). */
export const ORDER_STATUS = { None: 0, Held: 1, PartiallyRefunded: 2, Refunded: 3, Settled: 4 } as const;
export type OrderStatus = keyof typeof ORDER_STATUS;
const STATUS_NAMES = Object.keys(ORDER_STATUS) as OrderStatus[];
export function statusName(code: number): OrderStatus {
  return STATUS_NAMES[code] ?? "None";
}

// Single events, typed, for getLogsChunked.
export const paidEvent = parseAbiItem("event Paid(bytes32 indexed orderKey, bytes32 orderId, address indexed payer, uint256 amount)");
export const refundedEvent = parseAbiItem("event Refunded(bytes32 indexed orderKey, address indexed payer, uint256 amount, uint8 reason, address indexed by)");
export const settledEvent = parseAbiItem("event Settled(bytes32 indexed orderKey, uint256 toMerchant, uint256 fee)");
