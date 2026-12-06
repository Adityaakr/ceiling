// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

// Re-verification of the MUST fixes (H-01, M-01, M-04, M-06, L-06). Expected to FAIL on 4cfb721 and PASS once fixed.
import {CeilingVault} from "../src/CeilingVault.sol";
import {TestSupport} from "./TestSupport.sol";
import {MockToken, ModelChip} from "./Contracts.t.sol";

contract FixCheck is TestSupport {
    address internal constant SCAM = address(0x5CA4);

    function setUp() external {
        vm.warp(3 days);
        connect(address(new MockToken()), new ModelChip(), 1, 2, 3);
        certificate = register(1000, 500, 2000, 500, 700);
    }

    function _notPayable(uint256 policyId, uint256 payId, uint8 trigger) internal returns (bool) {
        try claims.file(policyId, payId, trigger, bytes32(0)) returns (uint256 id) {
            try claims.settle(id) returns (uint256) { return false; } catch { return true; }
        } catch { return true; }
    }

    // H-01a: flag older than the payment must not pay Trigger A
    function testFix_H01_PreFlaggedNotPaid() external {
        flagPayee(SCAM, keccak256("old"));
        vm.warp(block.timestamp + 1 days);
        uint256 policyId = fundAndBuy(2000);
        uint256 payId = pay(SCAM, 500); // unapproved payee
        assert(_notPayable(policyId, payId, 0));
    }

    // H-01b: allowlisted payee excluded from Trigger A even when flagged after payment
    function testFix_H01_AllowlistedExcluded() external {
        uint256 policyId = fundAndBuy(2000);
        vault.setAllowed(SCAM, true);
        uint256 payId = pay(SCAM, 700);
        vm.warp(block.timestamp + 1 hours);
        flagPayee(SCAM, keccak256("later"));
        assert(_notPayable(policyId, payId, 0));
    }

    // H-01c control: unapproved payee flagged after the payment still pays loss - $1
    function testFix_H01_ControlStillPays() external {
        uint256 policyId = fundAndBuy(2000);
        uint256 payId = pay(SCAM, 500);
        vm.warp(block.timestamp + 1 hours);
        flagPayee(SCAM, keccak256("later"));
        uint256 id = claims.file(policyId, payId, 0, bytes32(0));
        assert(claims.settle(id) == 400 * CENT);
    }

    // H-01d: same-block flag (flaggedAt == payment time) must not pay (strict >)
    function testFix_H01_SameTimestampFlagNotPaid() external {
        uint256 policyId = fundAndBuy(2000);
        uint256 payId = pay(SCAM, 500);
        flagPayee(SCAM, keccak256("same block"));
        assert(_notPayable(policyId, payId, 0));
    }

    // M-04: buy reverts after the permanent halt
    function testFix_M04_BuyBlockedAfterHalt() external {
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        vm.prank(GUARDIAN);
        pool.pausePayouts();
        require(token.approve(address(cover), 10e6));
        vm.expectRevert();
        cover.buy(vault, certificate, 2000);
    }

    // M-06: partial refunds reduce the Trigger B payout, never zero it, never raise it; total recovery <= loss
    function testFuzzFix_M06_PartialRefundReducesPayout(uint16 refundCents) external {
        uint256 r = uint256(refundCents) % 500; // 0..499 cents of a 500-cent payment
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        require(token.transfer(address(vault), 20e6));
        require(token.approve(address(cover), cover.quote(certificate, 2000) * CENT));
        uint256 policyId = cover.buy(vault, certificate, 2000);
        uint256 payId = pay(PAYEE, 500);
        uint256 id = claims.file(policyId, payId, 1, bytes32(0));
        if (r != 0) {
            vm.prank(PAYEE);
            require(token.approve(address(vault), r * CENT));
            vm.prank(PAYEE);
            vault.refund(payId, r * CENT);
        }
        vm.warp(block.timestamp + 3 days);
        vm.prank(REVIEWER_A);
        claims.review(id, true);
        vm.prank(REVIEWER_B);
        claims.review(id, true);
        uint256 net = 500 - r;
        uint256 expected = (net >> 1) > 100 ? (net >> 1) - 100 : 0;
        if (expected == 0) {
            vm.expectRevert();
            claims.settle(id);
        } else {
            uint256 payout = claims.settle(id);
            assert(payout == expected * CENT);
            assert(payout + r * CENT <= 500 * CENT); // owner never recovers more than was paid
        }
    }

    // M-06b: refund after settlement claws back the excess (no double recovery)
    function testFix_M06_RefundAfterSettleClawsBack() external {
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        require(token.transfer(address(vault), 20e6));
        require(token.approve(address(cover), cover.quote(certificate, 2000) * CENT));
        uint256 policyId = cover.buy(vault, certificate, 2000);
        uint256 payId = pay(PAYEE, 500);
        uint256 id = claims.file(policyId, payId, 1, bytes32(0));
        vm.warp(block.timestamp + 3 days);
        vm.prank(REVIEWER_A);
        claims.review(id, true);
        vm.prank(REVIEWER_B);
        claims.review(id, true);
        uint256 payout = claims.settle(id); // 150 cents
        uint256 poolBefore = pool.totalAssets();
        vm.prank(PAYEE);
        require(token.approve(address(vault), 500 * CENT));
        vm.prank(PAYEE);
        vault.refund(payId, 500 * CENT); // full refund
        assert(pool.totalAssets() == poolBefore + payout); // whole payout returned
    }

    // M-01a: a claim filed in time and blocked by the breaker can still settle after the window,
    // and expire cannot strand it (either expire waits or settle still pays).
    function testFix_M01_FiledClaimSurvivesWindow() external {
        require(token.approve(address(pool), 20e6));
        pool.deposit(20e6);
        require(token.transfer(address(vault), 20e6));
        require(token.approve(address(cover), cover.quote(certificate, 2000) * CENT));
        uint256 policyId = cover.buy(vault, certificate, 2000); // window ends 17d
        uint256 c1 = claims.file(policyId, pay(PAYEE, 500), 0, bytes32(0));
        vm.warp(block.timestamp + 1 days); // new-payee daily cap resets
        uint256 c2 = claims.file(policyId, pay(PAYEE, 500), 0, bytes32(0));
        vm.warp(block.timestamp + 1 hours);
        flagPayee(PAYEE, keccak256("scam"));
        vm.warp(17 days - 1 hours);
        claims.settle(c1);
        vm.warp(18 days); // next UTC day, past the window
        try cover.expire(policyId) {} catch {}
        uint256 lockedBefore = pool.locked();
        uint256 p2 = claims.settle(c2);
        assert(p2 == 400 * CENT);
        assert(pool.locked() <= lockedBefore && pool.locked() <= pool.totalAssets());
    }

    // M-01b: no late filing of stale claims after the window
    function testFix_M01_NoLateFiling() external {
        uint256 policyId = fundAndBuy(2000);
        uint256 payId = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1 hours);
        flagPayee(PAYEE, keccak256("scam"));
        vm.warp(3 days + 14 days); // == end + CLAIM_WINDOW
        vm.expectRevert();
        claims.file(policyId, payId, 0, bytes32(0));
    }

    // M-01c: a flag arriving after the window cannot revive an old filed claim (flag must be <= payment + 7d)
    function testFix_M01_LateFlagDoesNotReviveClaim() external {
        uint256 policyId = fundAndBuy(2000);
        uint256 id = claims.file(policyId, pay(PAYEE, 500), 0, bytes32(0));
        vm.warp(block.timestamp + 8 days);
        flagPayee(PAYEE, keccak256("too late"));
        vm.warp(block.timestamp + 30 days);
        vm.expectRevert();
        claims.settle(id);
    }

    // L-06: a removed flagger's confirmation no longer counts
    function testFix_L06_RemovedFlaggerDoesNotCount() external {
        address third = address(0x3333);
        flags.proposeFlagger(third, true);
        vm.warp(block.timestamp + 48 hours);
        flags.executeFlagger(third);
        vm.prank(FLAGGER_B);
        flags.flag(SCAM, 1, keccak256("e"));
        flags.proposeFlagger(FLAGGER_B, false);
        vm.warp(block.timestamp + 48 hours);
        flags.executeFlagger(FLAGGER_B);
        vm.prank(third);
        flags.flag(SCAM, 1, keccak256("e"));
        assert(flags.flaggedAt(SCAM) == 0);
    }
}
