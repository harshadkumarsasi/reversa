// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../../src/Reversa.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8Fork is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs Reversa against the REAL tUSD8 on a local fork of Aevum testnet. No funds needed:
///         `deal` writes a balance into the fork only.
///         Run with: make test-fork
///         Gas table: cd contracts && forge test --match-path test/fork/ReversaFork.t.sol \
///                    --fork-url https://rpc-test.qday.info --isolate --gas-report
contract ReversaForkTest is Test {
    ITUSD8Fork constant TUSD8 = ITUSD8Fork(0x456569838f1d43009A91ebA4263147Afd7233483);
    uint32 constant HOLD = 300;
    uint16 constant FEE_BPS = 100; // 1%

    Reversa rev;
    address owner = makeAddr("fork-owner");
    address payout = makeAddr("fork-payout");
    address feeRecipient = makeAddr("fork-fee");
    address agent = makeAddr("fork-agent");
    address relayer = makeAddr("fork-relayer");
    address buyer;
    uint256 buyerKey;

    function setUp() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        (buyer, buyerKey) = makeAddrAndKey("fork-buyer");
        rev = new Reversa(TUSD8, owner, payout, HOLD, FEE_BPS, feeRecipient);
        deal(address(TUSD8), buyer, 100e6);
        vm.prank(owner);
        rev.setAgent(agent, uint64(block.timestamp + 1 days), 20e6, 50e6, 200e6);
    }

    function _payGasless(bytes32 orderId, uint256 amount) internal returns (bytes32 key) {
        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(rev),
            value: amount,
            validAfter: 0,
            validBefore: deadline,
            nonce: rev.authNonce(buyer, orderId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, TUSD8.DOMAIN_SEPARATOR(), a);
        vm.prank(relayer); // the buyer never sends a transaction
        rev.payWithAuthorization(orderId, buyer, amount, 0, deadline, v, r, s);
        return rev.orderKeyOf(buyer, orderId);
    }

    /// The whole demo flow: gasless pay, agent refund, owner refund, settle after the hold window.
    function test_realTusd8_gaslessPay_agentRefund_ownerRefund_settle() public {
        bytes32 orderId = keccak256("fork-reversa-order");
        bytes32 key = _payGasless(orderId, 50e6);
        assertEq(TUSD8.balanceOf(address(rev)), 50e6);
        assertEq(TUSD8.balanceOf(buyer), 50e6);
        assertTrue(TUSD8.authorizationState(buyer, rev.authNonce(buyer, orderId)));

        vm.prank(agent);
        rev.refund(key, 10e6, 1); // defective
        vm.prank(owner);
        rev.refund(key, 5e6, 3); // duplicate charge
        assertEq(TUSD8.balanceOf(buyer), 65e6);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.PartiallyRefunded));

        // The agent cannot exceed its per-refund cap, even on the real token.
        vm.prank(agent);
        vm.expectRevert(Reversa.PerRefundCapExceeded.selector);
        rev.refund(key, 20e6 + 1, 0);

        vm.expectRevert(Reversa.HoldWindowOpen.selector);
        rev.settle(key);

        vm.warp(block.timestamp + HOLD);
        vm.prank(relayer);
        rev.settle(key);

        uint256 net = 35e6;
        uint256 fee = net * FEE_BPS / 10_000;
        assertEq(TUSD8.balanceOf(payout), net - fee);
        assertEq(TUSD8.balanceOf(feeRecipient), fee);
        assertEq(TUSD8.balanceOf(address(rev)), 0);
        assertEq(TUSD8.balanceOf(buyer), 65e6);
        assertEq(uint8(rev.statusOf(key)), uint8(Reversa.Status.Settled));
    }

    /// Standard approve + pay on the real token (also gives the gas table its `pay` row).
    function test_realTusd8_approveAndPay() public {
        vm.startPrank(buyer);
        TUSD8.approve(address(rev), 30e6);
        rev.pay(keccak256("fork-reversa-order-2"), 30e6);
        vm.stopPrank();
        assertEq(TUSD8.balanceOf(address(rev)), 30e6);
    }

    function test_realTusd8_signatureCannotBeReplayedOrReused() public {
        bytes32 orderId = keccak256("fork-reversa-order-3");
        uint256 deadline = block.timestamp + 1 hours;
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(rev),
            value: 10e6,
            validAfter: 0,
            validBefore: deadline,
            nonce: rev.authNonce(buyer, orderId)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, buyerKey, TUSD8.DOMAIN_SEPARATOR(), a);
        rev.payWithAuthorization(orderId, buyer, 10e6, 0, deadline, v, r, s);

        vm.expectRevert(); // real tUSD8 rejects the signature for a different order (nonce differs)
        rev.payWithAuthorization(keccak256("other"), buyer, 10e6, 0, deadline, v, r, s);
        vm.expectRevert(Reversa.AlreadyPaid.selector);
        rev.payWithAuthorization(orderId, buyer, 10e6, 0, deadline, v, r, s);
    }
}
