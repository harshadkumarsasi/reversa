// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Reversa} from "../src/Reversa.sol";

/// @notice Deploys Reversa against the real tUSD8 (Aevum testnet 44005, or `make fork` 440050).
///
///   Constructor arguments come from env vars (all optional except where noted):
///     OWNER          merchant / admin            default: the deployer
///     PAYOUT         where settled money goes     default: OWNER
///     FEE_RECIPIENT  where the fee goes           default: PAYOUT
///     FEE_BPS        fee in basis points, <= 500  default: 0
///     HOLD_SECONDS   refund window, 60s..30 days  default: 300 (5 minutes, DEMO ONLY;
///                                                 production would use days)
///   The token is always the real tUSD8. No keys are read here: the signer comes from
///   `--account <keystore name>` (Aevum) or `--unlocked` (local fork only).
///
///   make deploy-reversa-fork
///   make deploy-reversa-aevum ACCOUNT=<keystore name>
contract DeployReversa is Script {
    address constant AEVUM_TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;
    uint256 constant AEVUM_CHAIN = 44005;
    uint256 constant FORK_CHAIN = 440050;
    /// anvil's default accounts come from this public mnemonic.
    string constant ANVIL_MNEMONIC = "test test test test test test test test test test test junk";

    function run() external returns (Reversa rev) {
        require(
            block.chainid == AEVUM_CHAIN || block.chainid == FORK_CHAIN,
            "Reversa deploys only to Aevum testnet (44005) or `make fork` (440050)."
        );
        require(AEVUM_TUSD8.code.length > 0, "tUSD8 not found on this chain. Check the RPC.");

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        address owner = vm.envOr("OWNER", deployer);
        address payout = vm.envOr("PAYOUT", owner);
        address feeRecipient = vm.envOr("FEE_RECIPIENT", payout);
        // Range-check before narrowing, so a typo can't wrap around to a different valid value.
        uint256 feeRaw = vm.envOr("FEE_BPS", uint256(0));
        uint256 holdRaw = vm.envOr("HOLD_SECONDS", uint256(300));
        require(feeRaw <= 500, "FEE_BPS must be <= 500");
        require(holdRaw >= 60 && holdRaw <= 30 days, "HOLD_SECONDS must be 60..2592000");
        uint16 feeBps = uint16(feeRaw);
        uint32 holdSeconds = uint32(holdRaw);

        if (block.chainid == AEVUM_CHAIN) {
            // Anyone holding anvil's public keys could take control or take the money.
            require(!isAnvilAccount(owner), "OWNER is a public anvil account. Use your own address.");
            require(!isAnvilAccount(payout), "PAYOUT is a public anvil account. Use your own address.");
            require(!isAnvilAccount(feeRecipient), "FEE_RECIPIENT is a public anvil account.");
        }

        rev = new Reversa(IERC20(AEVUM_TUSD8), owner, payout, holdSeconds, feeBps, feeRecipient);
        vm.stopBroadcast();

        console.log("chainId      ", block.chainid);
        console.log("token        ", AEVUM_TUSD8);
        console.log("owner        ", owner);
        console.log("payout       ", payout);
        console.log("feeRecipient ", feeRecipient);
        console.log("feeBps       ", feeBps);
        console.log("holdSeconds  ", holdSeconds);
        console.log("Reversa      ", address(rev));
    }

    function isAnvilAccount(address a) internal pure returns (bool) {
        for (uint32 i = 0; i < 10; i++) {
            if (vm.addr(vm.deriveKey(ANVIL_MNEMONIC, i)) == a) return true;
        }
        return false;
    }
}
