// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { Script, console2 } from "forge-std/Script.sol";

import { Simple7702Account } from "account-abstraction/accounts/Simple7702Account.sol";
import { EntryPoint } from "account-abstraction/core/EntryPoint.sol";
import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";

import { MockUSDT } from "../contracts/MockUSDT.sol";
import { MuunUSDTVault } from "../contracts/MuunUSDTVault.sol";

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
            MuunUSDTVault vault
        )
    {
        bool allowOtherChain = vm.envOr("ALLOW_OTHER_CHAIN", false);
        require(
            block.chainid == PLATABERGET_CHAIN_ID || allowOtherChain,
            "unexpected chain; set ALLOW_OTHER_CHAIN=true only for local testing"
        );

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        uint256 muunKey = vm.envUint("MUUN_PRIVATE_KEY");
        address owner = vm.envAddress("MUUN_OWNER");
        require(owner != address(0), "MUUN_OWNER is zero");
        require(vm.addr(muunKey) == owner, "MUUN_PRIVATE_KEY does not control MUUN_OWNER");

        address configuredEntryPoint = vm.envOr("ENTRY_POINT_ADDRESS", CANONICAL_ENTRY_POINT);
        uint256 vaultLiquidity = vm.envOr("INITIAL_VAULT_LIQUIDITY", uint256(1_000_000e6));
        require(vaultLiquidity != 0, "INITIAL_VAULT_LIQUIDITY is zero");

        vm.startBroadcast(deployerKey);

        if (configuredEntryPoint.code.length == 0) {
            entryPoint = new EntryPoint();
        } else {
            _requireCompatibleV09EntryPoint(configuredEntryPoint);
            entryPoint = IEntryPoint(configuredEntryPoint);
        }

        // The account implementation must exist before the vault, which pins it as the only
        // EIP-7702 delegate whose code may interpret a sponsored exit.
        accountImplementation = new Simple7702Account(entryPoint);
        token = new MockUSDT();
        vault = new MuunUSDTVault(_config(owner, entryPoint, address(accountImplementation), address(token)));

        token.mint(address(vault), vaultLiquidity);

        uint256 vaultEth = vm.envOr("INITIAL_VAULT_ETH", uint256(0.5 ether));
        require(
            vaultEth >= 2 * vault.EMERGENCY_EXIT_COST(),
            "INITIAL_VAULT_ETH must cover one swap plus the standing top-up reserve"
        );
        (bool funded,) = payable(address(vault)).call{ value: vaultEth }("");
        require(funded, "staging the vault with ETH failed");

        vm.stopBroadcast();

        // addStake is onlyOwner, and the deployer is not the owner.
        uint256 stakeAmount = vm.envOr("PAYMASTER_STAKE", uint256(0.1 ether));
        uint32 unstakeDelaySec = uint32(vm.envOr("UNSTAKE_DELAY_SEC", uint256(86_400)));
        require(stakeAmount != 0, "PAYMASTER_STAKE is zero");

        vm.startBroadcast(muunKey);
        vault.addStake{ value: stakeAmount }(unstakeDelaySec);
        vm.stopBroadcast();

        console2.log("EntryPoint", address(entryPoint));
        console2.log("Simple7702Account implementation", address(accountImplementation));
        console2.log("MockUSDT", address(token));
        console2.log("MuunUSDTVault (vault + paymaster)", address(vault));
        console2.log("Vault mUSDT liquidity", vaultLiquidity);
        console2.log("EMERGENCY_EXIT_COST (wei)", vault.EMERGENCY_EXIT_COST());
        console2.log("EXIT_GAS_ENVELOPE", vault.EXIT_GAS_ENVELOPE());
        console2.log("Vault ETH balance", address(vault).balance);
        console2.log("EntryPoint deposit", vault.sponsorshipDeposit());
        console2.log("Stake", stakeAmount);
    }

    function _config(address owner, IEntryPoint entryPoint, address account, address token)
        private
        view
        returns (MuunUSDTVault.Config memory c)
    {
        c.token = token;
        c.owner = owner;
        c.entryPoint = entryPoint;
        c.accountImplementation = account;
        c.maxSponsoredFeePerGas = vm.envOr("MAX_SPONSORED_FEE_PER_GAS", uint256(50 gwei));

        // The four caps are the exit gas envelope; EMERGENCY_EXIT_COST is their sum times the
        // sponsored fee ceiling. Capping each dimension separately is what stops a self-bundling
        // claimant inflating preVerificationGas to extract the whole budget.
        c.preVerificationGasCap = vm.envOr("PRE_VERIFICATION_GAS_CAP", uint256(100_000));
        c.verificationGasLimitCap = vm.envOr("VERIFICATION_GAS_LIMIT_CAP", uint256(250_000));
        c.callGasLimitCap = vm.envOr("CALL_GAS_LIMIT_CAP", uint256(250_000));
        c.paymasterVerificationGasLimitCap =
            vm.envOr("PAYMASTER_VERIFICATION_GAS_LIMIT_CAP", uint256(100_000));
        c.maxPriorityFeePerGasCap = vm.envOr("MAX_PRIORITY_FEE_PER_GAS_CAP", uint256(2 gwei));

        c.topUpInterval = vm.envOr("TOPUP_INTERVAL", uint256(3600));
        c.topUpBounty = vm.envOr("TOPUP_BOUNTY", uint256(0.005 ether));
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
