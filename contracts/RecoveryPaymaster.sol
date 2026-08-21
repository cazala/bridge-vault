// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { BasePaymaster } from "account-abstraction/core/BasePaymaster.sol";
import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";
import { PackedUserOperation } from "account-abstraction/interfaces/PackedUserOperation.sol";
import { _packValidationData } from "account-abstraction/core/Helpers.sol";

interface IMuunUSDTVaultRecovery {
    function claimSelf(bytes32 swapId, uint256 amount, address recipient, uint48 expiry) external;
    function isReservation(bytes32 swapId, address claimant, uint256 amount, uint48 expiry)
        external
        view
        returns (bool);
}

/// @title RecoveryPaymaster
/// @notice ERC-4337 paymaster dedicated to emergency exits from one immutable vault.
contract RecoveryPaymaster is BasePaymaster {
    error ZeroAddress();
    error ZeroMaxCost();
    error UnsupportedCall();
    error InvalidRecovery();
    error MaxCostExceeded(uint256 maxCost, uint256 cap);

    bytes4 private constant EXECUTE_SELECTOR = bytes4(keccak256("execute(address,uint256,bytes)"));

    IMuunUSDTVaultRecovery public immutable vault;
    uint256 public immutable maxCostPerUserOp;

    constructor(
        IEntryPoint entryPoint_,
        address owner_,
        IMuunUSDTVaultRecovery vault_,
        uint256 maxCostPerUserOp_
    ) BasePaymaster(entryPoint_, owner_) {
        if (address(vault_) == address(0)) revert ZeroAddress();
        if (maxCostPerUserOp_ == 0) revert ZeroMaxCost();
        vault = vault_;
        maxCostPerUserOp = maxCostPerUserOp_;
    }

    function _validatePaymasterUserOp(PackedUserOperation calldata userOp, bytes32, uint256 maxCost)
        internal
        view
        override
        returns (bytes memory context, uint256 validationData)
    {
        if (maxCost > maxCostPerUserOp) revert MaxCostExceeded(maxCost, maxCostPerUserOp);

        uint48 expiry = _validateRecoveryCall(userOp.sender, userOp.callData);
        return (bytes(""), _packValidationData(false, expiry, 0));
    }

    function _validateRecoveryCall(address sender, bytes calldata outer)
        private
        view
        returns (uint48 expiry)
    {
        if (outer.length < 4 || _selector(outer) != EXECUTE_SELECTOR) revert UnsupportedCall();

        (address target, uint256 value, bytes memory inner) =
            abi.decode(outer[4:], (address, uint256, bytes));
        if (target != address(vault) || value != 0 || inner.length < 4) revert UnsupportedCall();
        if (_selectorMemory(inner) != IMuunUSDTVaultRecovery.claimSelf.selector) {
            revert UnsupportedCall();
        }

        (bytes32 swapId, uint256 amount, address recipient, uint48 reservationExpiry) =
            abi.decode(_slice4(inner), (bytes32, uint256, address, uint48));

        if (
            recipient == address(0)
                || !vault.isReservation(swapId, sender, amount, reservationExpiry)
        ) {
            revert InvalidRecovery();
        }
        return reservationExpiry;
    }

    function _selector(bytes calldata data) private pure returns (bytes4 sel) {
        assembly ("memory-safe") { sel := calldataload(data.offset) }
    }

    function _selectorMemory(bytes memory data) private pure returns (bytes4 sel) {
        assembly ("memory-safe") { sel := mload(add(data, 0x20)) }
    }

    function _slice4(bytes memory data) private pure returns (bytes memory out) {
        uint256 len = data.length - 4;
        out = new bytes(len);
        for (uint256 i = 0; i < len; ++i) {
            out[i] = data[i + 4];
        }
    }
}
