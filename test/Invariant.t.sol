// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { Test, StdInvariant } from "forge-std/Test.sol";

import { EntryPoint } from "account-abstraction/core/EntryPoint.sol";
import { IEntryPoint } from "account-abstraction/interfaces/IEntryPoint.sol";
import { Simple7702Account } from "account-abstraction/accounts/Simple7702Account.sol";

import { MockUSDT } from "../contracts/MockUSDT.sol";
import { MuunUSDTVault } from "../contracts/MuunUSDTVault.sol";

contract VaultHandler is Test {
    MuunUSDTVault public vault;
    MockUSDT public token;
    EntryPoint public entryPoint;
    address public owner;
    address public claimant;

    bytes32[] public ids;
    mapping(bytes32 => bool) public live;
    mapping(bytes32 => uint256) public amountOf;
    mapping(bytes32 => uint48) public expiryOf;

    uint256 public ghostReserved;
    uint256 public ghostInFlight;
    uint256 private _salt;

    constructor(
        MuunUSDTVault v,
        MockUSDT t,
        EntryPoint e,
        address o,
        address c
    ) {
        vault = v;
        token = t;
        entryPoint = e;
        owner = o;
        claimant = c;
    }

    function lock(uint256 amountSeed, uint256 ttlSeed) external {
        uint256 amount = bound(amountSeed, 1, 1_000e6);
        uint48 expiry = uint48(block.timestamp + bound(ttlSeed, 1, 30 days));
        bytes32 id = keccak256(abi.encode("swap", _salt++));

        vm.prank(owner);
        try vault.lock(id, claimant, amount, expiry) {
            ids.push(id);
            live[id] = true;
            amountOf[id] = amount;
            expiryOf[id] = expiry;
            ghostReserved += amount;
            ghostInFlight += 1;
        } catch { }
    }

    function claim(uint256 idxSeed) external {
        bytes32 id = _pick(idxSeed);
        if (id == bytes32(0)) return;

        vm.prank(claimant);
        try vault.claimSelf(id, amountOf[id], address(0xD00D), expiryOf[id]) {
            _release(id);
        } catch { }
    }

    function refundExpired(uint256 idxSeed) external {
        bytes32 id = _pick(idxSeed);
        if (id == bytes32(0)) return;

        try vault.refund(id, claimant, amountOf[id], expiryOf[id]) {
            _release(id);
        } catch { }
    }

    function topUp() external {
        vm.prank(owner);
        try vault.topUp() { } catch { }
    }

    function withdrawEth(uint256 amountSeed, bool fromDeposit) external {
        uint256 amount = bound(amountSeed, 1, 5 ether);
        vm.prank(owner);
        try vault.withdrawETH(payable(owner), amount, fromDeposit) { } catch { }
    }

    function fundVault(uint256 amountSeed) external {
        uint256 amount = bound(amountSeed, 0, 5 ether);
        vm.deal(address(vault), address(vault).balance + amount);
    }

    function warp(uint256 dtSeed) external {
        vm.warp(block.timestamp + bound(dtSeed, 1, 10 days));
    }

    function _pick(uint256 seed) private view returns (bytes32) {
        if (ids.length == 0) return bytes32(0);
        for (uint256 i = 0; i < ids.length; i++) {
            bytes32 id = ids[(seed + i) % ids.length];
            if (live[id]) return id;
        }
        return bytes32(0);
    }

    function _release(bytes32 id) private {
        live[id] = false;
        ghostReserved -= amountOf[id];
        ghostInFlight -= 1;
    }
}

contract VaultInvariantTest is StdInvariant, Test {
    uint256 internal constant ENVELOPE = 700_000;
    uint256 internal constant MAX_FEE = 50 gwei;
    uint256 internal constant COST = ENVELOPE * MAX_FEE;

    EntryPoint internal entryPoint;
    MockUSDT internal token;
    MuunUSDTVault internal vault;
    VaultHandler internal handler;
    address internal owner = address(0x0417);

    function setUp() public {
        entryPoint = new EntryPoint();
        Simple7702Account accountImpl = new Simple7702Account(IEntryPoint(address(entryPoint)));
        token = new MockUSDT();

        MuunUSDTVault.Config memory c;
        c.token = address(token);
        c.owner = owner;
        c.entryPoint = IEntryPoint(address(entryPoint));
        c.accountImplementation = address(accountImpl);
        c.maxSponsoredFeePerGas = MAX_FEE;
        c.preVerificationGasCap = 100_000;
        c.verificationGasLimitCap = 250_000;
        c.callGasLimitCap = 250_000;
        c.paymasterVerificationGasLimitCap = 100_000;
        c.maxPriorityFeePerGasCap = 2 gwei;
        c.topUpInterval = 1 days;
        c.topUpBounty = 0.005 ether;
        vault = new MuunUSDTVault(c);

        token.mint(address(vault), 1_000_000e6);
        vm.deal(address(vault), 20 ether);
        vm.deal(owner, 100 ether);
        vm.prank(owner);
        vault.addStake{ value: 1 ether }(uint32(1 days));

        handler = new VaultHandler(vault, token, entryPoint, owner, address(0xC1A1));
        targetContract(address(handler));
    }

    /// The property the whole design exists to buy: every live reservation is still backed.
    function invariant_everyLiveReservationIsBacked() public view {
        uint256 backing = address(vault).balance + vault.sponsorshipDeposit();
        assertGe(backing, vault.inFlight() * COST);
    }

    /// The accounting word is created once at deploy and never returns to zero.
    function invariant_accountingSlotNeverZero() public view {
        assertTrue(vm.load(address(vault), bytes32(0)) != bytes32(0));
    }

    function invariant_countersMatchGhostState() public view {
        assertEq(vault.reserved(), handler.ghostReserved());
        assertEq(vault.inFlight(), handler.ghostInFlight());
    }

    function invariant_usdtCoversReservations() public view {
        assertGe(token.balanceOf(address(vault)), vault.reserved());
    }
}
