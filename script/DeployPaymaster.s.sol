// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { Script, console2 } from "forge-std/Script.sol";

import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";

import { IMuunUSDTVaultRecovery, RecoveryPaymaster } from "../contracts/RecoveryPaymaster.sol";

contract DeployPaymaster is Script {
    uint256 private constant PLATABERGET_CHAIN_ID = 7_091_047_534;

    function run() external returns (RecoveryPaymaster paymaster) {
        require(block.chainid == PLATABERGET_CHAIN_ID, "unexpected chain");

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address owner = vm.envAddress("MUUN_OWNER");
        address entryPoint = vm.envAddress("ENTRY_POINT_ADDRESS");
        address vault = vm.envAddress("VAULT_ADDRESS");
        uint256 deposit = vm.envOr("INITIAL_PAYMASTER_DEPOSIT", uint256(0.1 ether));
        uint256 maxCostPerUserOp = vm.envOr("MAX_COST_PER_USER_OP", uint256(0.05 ether));

        require(owner != address(0), "MUUN_OWNER is zero");
        require(entryPoint.code.length != 0, "EntryPoint has no code");
        require(vault.code.length != 0, "vault has no code");
        require(deposit > maxCostPerUserOp, "deposit must exceed cap");

        vm.startBroadcast(deployerKey);
        paymaster = new RecoveryPaymaster(
            IEntryPoint(entryPoint),
            owner,
            IMuunUSDTVaultRecovery(vault),
            maxCostPerUserOp
        );
        paymaster.deposit{ value: deposit }();
        vm.stopBroadcast();

        console2.log("RecoveryPaymaster", address(paymaster));
        console2.log("Maximum cost per UserOperation", maxCostPerUserOp);
        console2.log("EntryPoint deposit", paymaster.getDeposit());
    }
}
