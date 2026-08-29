// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import { VaultTestBase } from "./VaultTestBase.sol";
import { MuunUSDTVault } from "../contracts/MuunUSDTVault.sol";

contract SponsorshipFundingTest is VaultTestBase {
    // --- the lock-time solvency gate --------------------------------------------------------

    function test_lock_succeedsAtExactBoundary() public {
        vm.deal(address(vault), 2 * COST);
        _lock(bytes32("a"), _defaultExpiry());
        assertEq(vault.inFlight(), 1);
    }

    function test_lock_revertsOneWeiBelowBoundary() public {
        vm.deal(address(vault), 2 * COST - 1);
        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                MuunUSDTVault.SponsorshipUnderfunded.selector, 2 * COST, 2 * COST - 1
            )
        );
        vault.lock(bytes32("a"), claimant, AMOUNT, _defaultExpiry());
    }

    /// The requirement is one budget per live swap plus the standing top-up reserve.
    function test_lock_requirementGrowsWithInFlight() public {
        vm.deal(address(vault), 3 * COST);
        _lock(bytes32("a"), _defaultExpiry());
        _lock(bytes32("b"), _defaultExpiry());

        vm.prank(owner);
        vm.expectRevert(
            abi.encodeWithSelector(
                MuunUSDTVault.SponsorshipUnderfunded.selector, 4 * COST, 3 * COST
            )
        );
        vault.lock(bytes32("c"), claimant, AMOUNT, _defaultExpiry());
    }

    /// Deposit and staged balance are interchangeable for the gate.
    function test_lock_countsDepositAndBalanceTogether() public {
        vm.deal(address(vault), COST);
        _fundDeposit(COST);
        _lock(bytes32("a"), _defaultExpiry());
        assertEq(vault.inFlight(), 1);
    }

    function test_lock_revertsWhenUnstaked() public {
        vm.prank(owner);
        vault.unlockStake();

        vm.prank(owner);
        vm.expectRevert(MuunUSDTVault.NotStaked.selector);
        vault.lock(bytes32("a"), claimant, AMOUNT, _defaultExpiry());
    }

    // --- topUp ------------------------------------------------------------------------------

    function test_topUp_movesExactlyTheGapAndIsIdempotent() public {
        _lock(bytes32("a"), _defaultExpiry());
        _lock(bytes32("b"), _defaultExpiry());

        uint256 balBefore = address(vault).balance;
        vm.prank(owner);
        vault.topUp();

        assertEq(vault.sponsorshipDeposit(), 2 * COST, "deposit covers both swaps");
        assertEq(address(vault).balance, balBefore - 2 * COST, "moved exactly the gap");

        uint256 balAfter = address(vault).balance;
        vm.prank(owner);
        vault.topUp();
        assertEq(address(vault).balance, balAfter, "second call is a no-op");
    }

    function test_topUp_ownerNeverPaid() public {
        _lock(bytes32("a"), _defaultExpiry());
        uint256 before = owner.balance;
        vm.prank(owner);
        vault.topUp();
        assertEq(owner.balance, before, "owner receives no bounty");
    }

    function test_topUp_strangerRevertsBeforeIntervalElapses() public {
        _lock(bytes32("a"), _defaultExpiry());
        address stranger = address(0x5747);

        vm.prank(stranger);
        vm.expectRevert(
            abi.encodeWithSelector(
                MuunUSDTVault.TopUpNotDue.selector, vault.heartbeat() + TOPUP_INTERVAL
            )
        );
        vault.topUp();
    }

    function test_topUp_strangerPaidOnceHeartbeatIsStale() public {
        _lock(bytes32("a"), _defaultExpiry());
        address stranger = address(0x5747);

        vm.warp(block.timestamp + TOPUP_INTERVAL + 1);
        vm.prank(stranger);
        vault.topUp();

        assertEq(vault.sponsorshipDeposit(), COST, "deposit repaired");
        assertEq(stranger.balance, TOPUP_BOUNTY, "caller was paid");
    }

    /// A stale heartbeat must not make the bounty farmable with no-op calls.
    function test_topUp_noBountyWhenNothingMoved() public {
        _lock(bytes32("a"), _defaultExpiry());
        vm.prank(owner);
        vault.topUp();

        vm.warp(block.timestamp + TOPUP_INTERVAL + 1);
        address stranger = address(0x5747);
        vm.prank(stranger);
        vm.expectRevert(MuunUSDTVault.NothingToTopUp.selector);
        vault.topUp();
    }

    /// The bounty is paid out of the standing reserve, never out of a reservation's budget.
    function test_topUp_bountyNeverBreachesSolvency() public {
        vm.deal(address(vault), 2 * COST);
        _lock(bytes32("a"), _defaultExpiry());

        // Leave exactly one budget and nothing spare.
        vm.deal(address(vault), COST);
        vm.warp(block.timestamp + TOPUP_INTERVAL + 1);

        address stranger = address(0x5747);
        vm.prank(stranger);
        vm.expectRevert();
        vault.topUp();

        assertEq(stranger.balance, 0);
    }

    function test_topUp_acceptsValue() public {
        _lock(bytes32("a"), _defaultExpiry());
        vm.deal(address(vault), 0);

        vm.prank(owner);
        vault.topUp{ value: COST }();
        assertEq(vault.sponsorshipDeposit(), COST);
    }

    // --- the property the standing reserve exists for ---------------------------------------

    /// After the owner stops acting, one permissionless, paid top-up must leave the deposit
    /// sufficient for every live reservation to exit.
    function test_oneTopUpSufficesForEveryoneAfterOwnerDisappears() public {
        uint256 n = 5;
        vm.deal(address(vault), (n + 1) * COST);
        for (uint256 i = 0; i < n; i++) {
            _lock(bytes32(i + 1), _defaultExpiry());
        }
        assertEq(vault.inFlight(), n);
        assertEq(vault.sponsorshipDeposit(), 0, "owner never topped up");

        vm.warp(block.timestamp + TOPUP_INTERVAL + 1);
        address rescuer = address(0x2E5C);
        vm.prank(rescuer);
        vault.topUp();

        assertGe(
            vault.sponsorshipDeposit(), n * COST, "one top-up funds every remaining exit"
        );
        assertEq(rescuer.balance, TOPUP_BOUNTY, "rescuer was paid");
    }

    // --- withdrawal gating ------------------------------------------------------------------

    function test_withdrawETH_balanceBranchGated() public {
        vm.deal(address(vault), 2 * COST);
        _lock(bytes32("a"), _defaultExpiry());

        vm.prank(owner);
        vm.expectRevert();
        vault.withdrawETH(payable(owner), COST + 1, false);

        vm.prank(owner);
        vault.withdrawETH(payable(owner), COST, false);
        assertEq(address(vault).balance, COST);
    }

    function test_withdrawETH_depositBranchGated() public {
        vm.deal(address(vault), 0);
        _fundDeposit(2 * COST);
        _lock(bytes32("a"), _defaultExpiry());

        vm.prank(owner);
        vm.expectRevert();
        vault.withdrawETH(payable(owner), COST + 1, true);

        vm.prank(owner);
        vault.withdrawETH(payable(owner), COST, true);
        assertEq(vault.sponsorshipDeposit(), COST);
    }

    /// Draining the deposit while leaving the ETH in the contract must not pass the gate.
    function test_withdrawETH_cannotShuffleBetweenPools() public {
        vm.deal(address(vault), 0);
        _fundDeposit(2 * COST);
        _lock(bytes32("a"), _defaultExpiry());

        vm.prank(owner);
        vm.expectRevert();
        vault.withdrawETH(payable(owner), 2 * COST, true);
    }

    function test_withdrawETH_onlyOwner() public {
        vm.expectRevert(MuunUSDTVault.NotOwner.selector);
        vault.withdrawETH(payable(address(this)), 1, false);
    }

    // --- stake gating -----------------------------------------------------------------------

    function test_unlockStake_blockedWhileInFlight() public {
        _lock(bytes32("a"), _defaultExpiry());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MuunUSDTVault.SponsorshipInUse.selector, 1));
        vault.unlockStake();
    }

    function test_withdrawStake_blockedWhileInFlight() public {
        _lock(bytes32("a"), _defaultExpiry());
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(MuunUSDTVault.SponsorshipInUse.selector, 1));
        vault.withdrawStake(payable(owner));
    }

    function test_unlockStake_allowedWhenIdle() public {
        vm.prank(owner);
        vault.unlockStake();
    }

    function test_stakeFunctions_onlyOwner() public {
        vm.expectRevert(MuunUSDTVault.NotOwner.selector);
        vault.unlockStake();
        vm.expectRevert(MuunUSDTVault.NotOwner.selector);
        vault.addStake(1);
    }

    // --- packed accounting ------------------------------------------------------------------

    function test_accountingSlotIsNeverZero() public {
        assertEq(uint256(vm.load(address(vault), bytes32(0))), 1, "non-zero at deploy");

        bytes32 swapId = bytes32("a");
        uint48 expiry = _defaultExpiry();
        _lock(swapId, expiry);
        assertTrue(vm.load(address(vault), bytes32(0)) != bytes32(0));

        vm.warp(uint256(expiry) + 1);
        vault.refund(swapId, claimant, AMOUNT, expiry);
        assertTrue(vm.load(address(vault), bytes32(0)) != bytes32(0), "non-zero once drained");
        assertEq(vault.reserved(), 0);
        assertEq(vault.inFlight(), 0);
    }

    function test_lockRefreshesHeartbeatInTheSameWord() public {
        _lock(bytes32("a"), _defaultExpiry());
        assertEq(vault.heartbeat(), block.timestamp);

        vm.warp(block.timestamp + 5000);
        _lock(bytes32("b"), _defaultExpiry());
        assertEq(vault.heartbeat(), block.timestamp, "refreshed by the lock SSTORE");
    }

    /// Consuming a reservation must not clobber the heartbeat.
    function test_consumePreservesHeartbeat() public {
        bytes32 swapId = bytes32("a");
        uint48 expiry = _defaultExpiry();
        _lock(swapId, expiry);
        uint256 hb = vault.heartbeat();

        vm.warp(uint256(expiry) + 1);
        vault.refund(swapId, claimant, AMOUNT, expiry);
        assertEq(vault.heartbeat(), hb);
    }

    function test_countersDecrementOnClaimSelf() public {
        bytes32 swapId = bytes32("a");
        uint48 expiry = _defaultExpiry();
        _lock(swapId, expiry);

        vm.prank(claimant);
        vault.claimSelf(swapId, AMOUNT, recipient, expiry);

        assertEq(vault.inFlight(), 0);
        assertEq(vault.reserved(), 0);
        assertEq(token.balanceOf(recipient), AMOUNT);
    }

    function test_countersDecrementOnClaimBySig() public {
        bytes32 swapId = bytes32("a");
        uint48 expiry = _defaultExpiry();
        _lock(swapId, expiry);

        bytes32 digest = vault.claimDigest(swapId, AMOUNT, recipient, expiry);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(claimantKey, digest);
        vault.claimBySig(swapId, AMOUNT, recipient, expiry, abi.encodePacked(r, s, v));

        assertEq(vault.inFlight(), 0);
        assertEq(vault.reserved(), 0);
        assertEq(token.balanceOf(recipient), AMOUNT);
    }

    /// A stalled owner must not be able to inflate inFlight forever.
    function test_refundIsPermissionlessAfterExpiry() public {
        bytes32 swapId = bytes32("a");
        uint48 expiry = _defaultExpiry();
        _lock(swapId, expiry);

        vm.expectRevert(MuunUSDTVault.ReservationNotExpired.selector);
        vault.refund(swapId, claimant, AMOUNT, expiry);

        vm.warp(uint256(expiry) + 1);
        vm.prank(address(0xBEEF));
        vault.refund(swapId, claimant, AMOUNT, expiry);
        assertEq(vault.inFlight(), 0);
    }

    function testFuzz_countersTrackGhostState(uint8 nRaw) public {
        uint256 n = bound(uint256(nRaw), 1, 20);
        vm.deal(address(vault), (n + 1) * COST);

        uint48 expiry = _defaultExpiry();
        for (uint256 i = 0; i < n; i++) {
            _lock(bytes32(i + 1), expiry);
        }
        assertEq(vault.inFlight(), n);
        assertEq(vault.reserved(), n * AMOUNT);

        vm.warp(uint256(expiry) + 1);
        for (uint256 i = 0; i < n; i++) {
            vault.refund(bytes32(i + 1), claimant, AMOUNT, expiry);
        }
        assertEq(vault.inFlight(), 0);
        assertEq(vault.reserved(), 0);
    }
}
