// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { Script, console2 } from "forge-std/Script.sol";

import { Simple7702Account } from "account-abstraction/accounts/Simple7702Account.sol";
import { EntryPoint } from "account-abstraction/core/EntryPoint.sol";
import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";

import { MockUSDT } from "../contracts/MockUSDT.sol";
import { MuunUSDTVault } from "../contracts/MuunUSDTVault.sol";
import { IMuunUSDTVaultRecovery, RecoveryPaymaster } from "../contracts/RecoveryPaymaster.sol";

contract Deploy is Script {
    uint256 private constant PLATABERGET_CHAIN_ID = 7_091_047_534;
    address private constant CANONICAL_ENTRY_POINT = 0x433709009B8330FDa32311DF1C2AFA402eD8D009;
    bytes32 private constant PACKED_USER_OP_TYPEHASH = keccak256(
        "PackedUserOperation(address sender,uint256 nonce,bytes initCode,bytes callData,bytes32 accountGasLimits,uint256 preVerificationGas,bytes32 gasFees,bytes paymasterAndData)"
    );

    function run()
        external
        returns (
            IEntryPoint entryPoint,
            Simple7702Account accountImplementation,
            MockUSDT token,
            MuunUSDTVault vault,
            RecoveryPaymaster paymaster
        )
    {
        bool allowOtherChain = vm.envOr("ALLOW_OTHER_CHAIN", false);
        require(
            block.chainid == PLATABERGET_CHAIN_ID || allowOtherChain,
            "unexpected chain; set ALLOW_OTHER_CHAIN=true only for local testing"
        );

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address owner = vm.envAddress("MUUN_OWNER");
        address configuredEntryPoint = vm.envOr("ENTRY_POINT_ADDRESS", CANONICAL_ENTRY_POINT);
        uint256 vaultLiquidity = vm.envOr("INITIAL_VAULT_LIQUIDITY", uint256(1_000_000e6));
        uint256 paymasterDeposit = vm.envOr("INITIAL_PAYMASTER_DEPOSIT", uint256(0.1 ether));
        uint256 maxCostPerUserOp = vm.envOr("MAX_COST_PER_USER_OP", uint256(0.01 ether));

        require(owner != address(0), "MUUN_OWNER is zero");
        require(vaultLiquidity != 0, "INITIAL_VAULT_LIQUIDITY is zero");
        require(paymasterDeposit > maxCostPerUserOp, "paymaster deposit must exceed cap");

        vm.startBroadcast(deployerKey);

        if (configuredEntryPoint.code.length == 0) {
            entryPoint = new EntryPoint();
        } else {
            _requireCompatibleV09EntryPoint(configuredEntryPoint);
            entryPoint = IEntryPoint(configuredEntryPoint);
        }

        accountImplementation = new Simple7702Account(entryPoint);
        token = new MockUSDT();
        vault = new MuunUSDTVault(address(token), owner);
        paymaster = new RecoveryPaymaster(
            entryPoint, owner, IMuunUSDTVaultRecovery(address(vault)), maxCostPerUserOp
        );

        token.mint(address(vault), vaultLiquidity);
        paymaster.deposit{ value: paymasterDeposit }();

        vm.stopBroadcast();

        console2.log("EntryPoint", address(entryPoint));
        console2.log("Simple7702Account implementation", address(accountImplementation));
        console2.log("MockUSDT", address(token));
        console2.log("MuunUSDTVault", address(vault));
        console2.log("RecoveryPaymaster", address(paymaster));
        console2.log("Vault mUSDT liquidity", vaultLiquidity);
        console2.log("Paymaster EntryPoint deposit", paymaster.getDeposit());
    }

    function _requireCompatibleV09EntryPoint(address candidate) private view {
        (bool ok, bytes memory result) =
            candidate.staticcall(abi.encodeWithSignature("getPackedUserOpTypeHash()"));
        require(
            ok && result.length == 32 && abi.decode(result, (bytes32)) == PACKED_USER_OP_TYPEHASH,
            "configured EntryPoint is not compatible with v0.9"
        );
    }
}
