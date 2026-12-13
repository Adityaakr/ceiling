// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, TapeOut} from "../src/TapeOut.sol";
import {CeilingVault} from "../src/CeilingVault.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {CoverDesk} from "../src/CoverDesk.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {TestSupport} from "./TestSupport.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor() {
        balanceOf[msg.sender] = 1_000e6;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value;
        return true;
    }
}

contract ModelChip is IProcessor {
    function netlist(uint256) external pure returns (bytes memory) {
        return hex"00";
    }

    function circuitInfo(uint256 id) external pure returns (uint32, uint32, uint32, uint32) {
        if (id == 2 || id == 4) return (22, 16, 0, 1);
        if (id == 3) return (44, 16, 0, 1);
        return (54, 2, 0, 1);
    }

    function eval(uint256 id, bytes calldata inputs) external pure returns (bytes memory) {
        uint256 input;
        for (uint256 i; i < inputs.length; ++i) {
            input |= uint256(uint8(inputs[i])) << (8 * i);
        }
        if (id == 1) {
            uint256 amount = uint16(input);
            uint256 spent = uint16(input >> 16);
            uint256 spentNew = uint16(input >> 32);
            bool approved = input & (1 << 48) != 0;
            if (input >> 49 >= 24) return hex"00";
            if (amount > 700) return hex"02";
            if (amount <= 1000 && spent + amount <= 2000 && (approved || (amount <= 500 && spentNew + amount <= 500))) {
                return hex"01";
            }
            return hex"00";
        }
        uint256 result;
        if (id == 2 || id == 4) {
            if (id == 4) {
                result = 80;
            } else {
                uint256 limit = input & 0xfffff;
                result = (limit >> 7) + ((input >> 20 & 1) + (input >> 21 & 1)) * (limit >> 8);
                if (result < 50) result = 50;
            }
        } else {
            uint256 loss = uint16(input);
            uint256 remaining = input >> 17 & 0xfffff;
            bool triggerB = input & (1 << 16) != 0;
            uint256 facts = input >> 37;
            bool eligible = (facts & 3) == 3 && (triggerB ? (facts & 120) == 120 : (facts & 4) != 0);
            if (eligible) {
                uint256 base = triggerB ? loss >> 1 : loss;
                if (base > 100) {
                    result = base - 100;
                    if (result > remaining) result = remaining;
                }
            }
        }
        return abi.encodePacked(uint8(result), uint8(result >> 8));
    }
}

interface LogVm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

contract ContractsTest is TestSupport {
    function setUp() external {
        vm.warp(3 days);
        connect(address(new MockToken()), new ModelChip(), 1, 2, 3);
        certificate = register(1000, 500, 2000, 500, 700);
    }

    function testFuzzShareRoundingDoesNotMintZeroOrOverpay(uint96 raw) external {
        uint256 assets = uint256(raw) % 50e6 + 10_000;
        require(token.approve(address(pool), assets));
        uint256 shares = pool.deposit(assets);
        assert(shares != 0 && pool.locked() <= pool.totalAssets());
        uint256 out = pool.withdraw(shares);
        assert(out != 0 && out <= assets);
        assert(pool.sharesOf(address(this)) == 0 && pool.locked() <= pool.totalAssets());
    }

    function testFuzzLockedTracksOpenPolicies(uint256 seed) external {
        require(token.approve(address(pool), 300e6));
        pool.deposit(100e6);
        require(token.approve(address(cover), type(uint256).max));
        uint256 sum;
        for (uint256 step; step < 8; ++step) {
            uint32 limit = uint32((uint256(keccak256(abi.encode(seed, step))) % 2000) + 100);
            if (uint256(limit) * CENT > pool.freeAssets()) break;
            uint256 policyId = pricedBuy(limit);
            sum += uint256(limit) * CENT;
            assert(pool.locked() == sum && pool.locked() <= pool.totalAssets());
            if (step % 2 == 1) {
                vm.warp(block.timestamp + 14 days);
                cover.expire(policyId);
                sum -= uint256(limit) * CENT;
                assert(pool.locked() == sum);
            }
        }
    }

    function testFuzzSaturation(uint256 amount, uint256 spent, uint256 spentNew, bool approved, uint8 hour)
        external
        pure
    {
        uint256 inputs = TapeOut.packPolicy(amount, spent, spentNew, approved, hour % 24);
        assert(uint16(inputs) == (amount < 65535 ? amount : 65535));
        assert(uint16(inputs >> 16) == (spent < 65535 ? spent : 65535));
        assert(uint16(inputs >> 32) == (spentNew < 65535 ? spentNew : 65535));
        assert(inputs >> 48 & 1 == (approved ? 1 : 0));
        assert(inputs >> 49 == hour % 24);
    }

    function testFuzzDailyCaps(uint256 seed) external {
        require(token.transfer(address(vault), 200e6));
        uint256 total;
        uint256 newTotal;
        for (uint256 i; i < 30; ++i) {
            uint256 random = uint256(keccak256(abi.encode(seed, i)));
            bool approved = random & 1 == 1;
            uint256 cents = (random >> 1) % 720 + 1;
            vault.setAllowed(PAYEE, approved);
            uint256 payId = pay(PAYEE, cents);
            if (vault.payment(payId).outcome == CeilingVault.Outcome.Paid) {
                total += cents;
                if (!approved) newTotal += cents;
            }
        }
        assert(total == vault.spent() && newTotal == vault.spentNew());
        assert(total <= 2000 && newTotal <= 500);
        vm.warp(4 days);
        vault.setAllowed(PAYEE, false);
        assert(vault.payment(pay(PAYEE, 500)).outcome == CeilingVault.Outcome.Paid);
        assert(vault.spent() == 500 && vault.spentNew() == 500);
    }

    function testChallengeRevokesBreakingCertificate() external {
        uint256 input = TapeOut.packPolicy(500, 0, 0, false, 0);
        vm.expectRevert();
        registry.challenge(certificate, input);
        bytes32 invalid = register(400, 400, 2000, 500, 700);
        registry.challenge(invalid, input);
        assert(!registry.isValid(invalid));
        vm.expectRevert();
        cover.quote(invalid, 100);
    }

    function testChallengeBondIsWithdrawableExactlyOnce() external {
        uint256 bond = 0.001 ether;
        vm.deal(address(this), bond);
        CertificateRegistry bonded = new CertificateRegistry(processor, address(this), bond);
        CertificateRegistry.Certificate memory cert = registry.get(certificate);
        cert.limits.capTx = 400;
        bytes32 broken = bonded.register{value: bond}(cert, "");
        vm.prank(PAYEE);
        bonded.challenge(broken, TapeOut.packPolicy(500, 0, 0, false, 0));
        assert(bonded.rewards(PAYEE) == bond);
        vm.prank(PAYEE);
        bonded.withdrawReward();
        assert(PAYEE.balance == bond);
        vm.expectRevert();
        vm.prank(PAYEE);
        bonded.withdrawReward();
    }

    function testRejectsMalleableProverSignature() external {
        uint256 key = 0xA11CE;
        address prover = vm.addr(key);
        CertificateRegistry signed = new CertificateRegistry(processor, prover, 0);
        CertificateRegistry.Certificate memory cert = registry.get(certificate);
        bytes32 id = signed.certificateId(cert);
        bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", id));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        uint256 n = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes32 highS = bytes32(n - uint256(s));
        uint8 flipped = v == 27 ? 28 : 27;
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid signature"));
        signed.register(cert, abi.encodePacked(r, highS, flipped));
        signed.register(cert, abi.encodePacked(r, s, v));
        assert(signed.isValid(id));
    }

    function testFlagDeskNeedsTwoConfirmationsAndATimelock() external {
        uint256 policyId = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1);
        uint8 goplus = flags.SOURCE_GOPLUS();
        flags.flag(PAYEE, goplus, keccak256("goplus"));
        assert(flags.flaggedAt(PAYEE) == 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Already flagged"));
        flags.flag(PAYEE, goplus, keccak256("goplus"));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid flag"));
        flags.flag(PAYEE, 0, keccak256("goplus"));
        uint256 first = block.timestamp;
        uint8 desk = flags.SOURCE_DESK();
        vm.warp(first + 2 days);
        vm.prank(FLAGGER_B);
        flags.flag(PAYEE, desk, keccak256("later"));
        assert(flags.flaggedAt(PAYEE) == first);
        (uint64 recorded, uint8 source,,) = flags.flags(PAYEE);
        assert(recorded == first && source == goplus);
        claims.settle(claims.file(policyId, payId, 0));

        address added = address(0xBEEF);
        vm.prank(PAYEE);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid flagger proposal"));
        flags.proposeFlagger(added, true);
        flags.proposeFlagger(added, true);
        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Flagger timelock"));
        flags.executeFlagger(added);
        vm.warp(block.timestamp + 1);
        flags.executeFlagger(added);
        assert(flags.flaggers(added));
        flags.proposeFlagger(added, false);
        vm.warp(block.timestamp + 48 hours);
        flags.executeFlagger(added);
        assert(!flags.flaggers(added));
    }

    function testRemovedFlaggerConfirmationsDoNotCount() external {
        address third = address(0x3333);
        uint8 goplus = flags.SOURCE_GOPLUS();
        uint8 desk = flags.SOURCE_DESK();
        flags.proposeFlagger(third, true);
        vm.warp(block.timestamp + 48 hours);
        flags.executeFlagger(third);
        vm.prank(FLAGGER_B);
        flags.flag(PAYEE, goplus, keccak256("pre"));
        uint64 stale = uint64(block.timestamp);
        flags.proposeFlagger(FLAGGER_B, false);
        vm.warp(block.timestamp + 48 hours);
        flags.executeFlagger(FLAGGER_B);
        assert(!flags.flaggers(FLAGGER_B) && flags.flaggedAt(PAYEE) == 0);
        vm.prank(third);
        flags.flag(PAYEE, desk, keccak256("one"));
        assert(flags.flaggedAt(PAYEE) == 0);
        flags.flag(PAYEE, goplus, keccak256("second live"));
        assert(flags.flaggedAt(PAYEE) == uint64(block.timestamp) && flags.flaggedAt(PAYEE) != stale);
    }

    function testPreFlaggedPayeeIsNotAutoClaimable() external {
        flagPayee(PAYEE, keccak256("old"));
        vm.warp(block.timestamp + 1 days);
        uint256 policyId = fundAndBuy(2000);
        uint256 claimId = claims.file(policyId, pay(PAYEE, 500), 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "No payable loss"));
        claims.settle(claimId);
        assert(pool.locked() == 2000 * CENT && token.balanceOf(address(vault)) == 30e6 - 5e6);
    }

    function testSetAllowedWithdrawAndRecordPayoutEmit() external {
        LogVm logs = LogVm(address(vm));
        logs.recordLogs();
        vault.setAllowed(PAYEE, true);
        LogVm.Log[] memory entries = logs.getRecordedLogs();
        assert(entries[entries.length - 1].topics[0] == keccak256("Allowed(address,bool)"));
        require(token.transfer(address(vault), CENT));
        logs.recordLogs();
        vault.withdraw(address(this), CENT);
        entries = logs.getRecordedLogs();
        assert(_saw(entries, keccak256("VaultWithdrawal(address,uint256)")));
        logs.recordLogs();
        vm.prank(address(claims));
        vault.recordPayout(1, CENT, false);
        entries = logs.getRecordedLogs();
        assert(_saw(entries, keccak256("PayoutRecorded(uint256,uint256)")));
        assert(vault.reimbursement(1) == CENT);
    }

    function pricedBuy(uint32 limit) private returns (uint256) {
        uint256 premium = cover.quote(certificate, limit) * CENT;
        require(token.approve(address(cover), premium));
        return cover.buy(vault, certificate, limit, premium);
    }

    function testDeployRejectsDeployerAdminRoles() external {
        address deployer = address(0xD1);
        Deploy script = new Deploy();
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Role matches deployer"));
        script.assertRoles(deployer, deployer, address(0x2), address(0x3), address(0x4), address(0x5), address(0x6));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Roles must be distinct"));
        script.assertRoles(deployer, address(0x2), address(0x2), address(0x3), address(0x4), address(0x5), address(0x6));
        script.assertRoles(deployer, address(0x1), address(0x2), address(0x3), address(0x4), address(0x5), address(0x6));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid cover desk"));
        new CoverDesk(registry, factory, pool, TREASURY, address(this), 2);
    }

    function testProposalsCanBeCancelledAndExpireAfterSevenDays() external {
        address added = address(0xBEEF);
        flags.proposeFlagger(added, true);
        flags.cancelFlagger(added);
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Flagger timelock"));
        flags.executeFlagger(added);
        flags.proposeFlagger(added, true);
        vm.warp(block.timestamp + 48 hours + 7 days);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Flagger timelock"));
        flags.executeFlagger(added);
        assert(!flags.flaggers(added));

        vm.prank(PRICING_ADMIN);
        cover.proposePricingChip(4);
        vm.prank(PRICING_ADMIN);
        cover.cancelPricingChip();
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Pricing timelock"));
        cover.activatePricingChip();
        vm.prank(PRICING_ADMIN);
        cover.proposePricingChip(4);
        vm.warp(block.timestamp + 48 hours + 7 days);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Pricing timelock"));
        cover.activatePricingChip();
        assert(cover.pricingChip() == 2);
    }

    function testBuyRevertsAboveMaxPremium() external {
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        require(token.transfer(address(vault), 10e6));
        uint256 premium = cover.quote(certificate, 2000) * CENT;
        require(token.approve(address(cover), premium));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Premium too high"));
        cover.buy(vault, certificate, 2000, premium - 1);
        assert(cover.buy(vault, certificate, 2000, premium) == 1);
    }

    function testBuyRejectsCoverAboveFreeCapital() external {
        require(token.approve(address(pool), 50e6));
        pool.deposit(50e6);
        require(token.transfer(address(vault), 10e6));
        uint256 premium = cover.quote(certificate, 6000) * CENT;
        require(token.approve(address(cover), premium));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Insufficient capital"));
        cover.buy(vault, certificate, 6000, premium);
        assert(pool.locked() == 0 && cover.policyCount() == 0);

        pricedBuy(5000);
        assert(pool.locked() == 50e6 && pool.locked() <= pool.totalAssets());
        uint32 overCapacity = uint32(pool.freeAssets() / CENT) + 1;
        premium = cover.quote(certificate, overCapacity) * CENT;
        require(token.approve(address(cover), premium));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Insufficient capital"));
        cover.buy(vault, certificate, overCapacity, premium);
        assert(pool.locked() == 50e6 && pool.locked() <= pool.totalAssets());
    }

    function _saw(LogVm.Log[] memory entries, bytes32 topic) private pure returns (bool) {
        for (uint256 i; i < entries.length; ++i) {
            if (entries[i].topics[0] == topic) return true;
        }
        return false;
    }

    function testAllowlistedPayeeCannotFileEitherTrigger() external {
        uint256 policyId = fundAndBuy(2000);
        vault.setAllowed(PAYEE, true);
        uint256 payId = pay(PAYEE, 500);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Allowlisted payee excluded"));
        claims.file(policyId, payId, 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Allowlisted payee excluded"));
        claims.file(policyId, payId, 1);
        assert(claims.claimCount() == 0);
    }

    function testTriggerBPaysHalfAfterTwoReviews() external {
        uint256 policyId = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        bytes32 commitment = keccak256("tap12-promise");
        uint256 claimId = claims.file(policyId, payId, 1, commitment);
        (,,,,,,, bytes32 stored) = claims.claims(claimId);
        assert(stored == commitment);
        (,,,, uint8 trigger,,,) = claims.claims(claimId);
        assert(trigger == 1);
        vm.prank(REVIEWER_A);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Review window closed"));
        claims.review(claimId, true);
        vm.warp(block.timestamp + 3 days);
        vm.prank(PAYEE);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Reviewer required"));
        claims.review(claimId, true);
        vm.prank(REVIEWER_A);
        claims.review(claimId, true);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "No payable loss"));
        claims.settle(claimId);
        vm.prank(REVIEWER_A);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Already reviewed"));
        claims.review(claimId, true);
        vm.prank(REVIEWER_B);
        claims.review(claimId, true);
        uint256 payout = claims.settle(claimId);
        assert(payout == 150 * CENT && payout <= 14000 * CENT);
        assert(pool.locked() <= pool.totalAssets() && claims.settledInTerm(policyId) == 1);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Claim already paid or expired"));
        claims.settle(claimId);
    }

    function testTriggerBExcludesAllowlistLateFilingAndRefunds() external {
        uint256 policyId = fundAndBuy(14000);
        vault.setAllowed(PAYEE, true);
        uint256 allowedPay = pay(PAYEE, 500);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Allowlisted payee excluded"));
        claims.file(policyId, allowedPay, 1);
        vault.setAllowed(PAYEE, false);
        vm.warp(block.timestamp + 1 days);
        uint256 payId = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1 days + 1);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Filing window closed"));
        claims.file(policyId, payId, 1);
        vm.warp(block.timestamp + 1 days);
        uint256 refundedPay = pay(PAYEE, 500);
        uint256 claimId = claims.file(policyId, refundedPay, 1, bytes32(0));
        vm.prank(PAYEE);
        require(token.approve(address(vault), 5e6));
        vm.prank(PAYEE);
        vault.refund(refundedPay, 5e6);
        vm.warp(block.timestamp + 3 days);
        vm.prank(REVIEWER_A);
        claims.review(claimId, true);
        vm.prank(REVIEWER_B);
        claims.review(claimId, true);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "No payable loss"));
        claims.settle(claimId);
        assert(pool.locked() == 14000 * CENT);
    }

    function testFiledClaimSurvivesTheBreakerAndBlocksExpire() external {
        require(token.approve(address(pool), 30e6));
        pool.deposit(20e6);
        require(token.transfer(address(vault), 20e6));
        uint256 policyId = pricedBuy(2000);
        uint256 firstPay = pay(PAYEE, 400);
        vm.warp(block.timestamp + 1 days);
        uint256 secondPay = pay(PAYEE, 400);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("late"));
        uint256 firstClaim = claims.file(policyId, firstPay, 0);
        uint256 secondClaim = claims.file(policyId, secondPay, 0);
        vm.warp(17 days - 1 hours);
        assert(claims.settle(firstClaim) == 300 * CENT);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Payout breaker"));
        claims.settle(secondClaim);
        vm.warp(17 days);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Unsettled claims"));
        cover.expire(policyId);
        vm.warp(block.timestamp + 1 days);
        assert(claims.settle(secondClaim) == 300 * CENT);
        assert(cover.policy(policyId).remaining == 1400);
        cover.expire(policyId);
        assert(cover.policy(policyId).remaining == 0 && pool.locked() == 0);
    }

    function testHoldAboveCounterexampleRevokesAndSlashes() external {
        uint256 bond = 0.01 ether;
        vm.deal(address(this), bond);
        CertificateRegistry bonded = new CertificateRegistry(processor, address(this), bond);
        CertificateRegistry.Certificate memory cert = registry.get(certificate);
        cert.limits.holdAbove = 100;
        bytes32 id = bonded.register{value: bond}(cert, "");
        uint256 honest = TapeOut.packPolicy(50, 0, 0, true, 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "No counterexample"));
        bonded.challenge(id, honest);
        assert(bonded.isValid(id) && bonded.rewards(PAYEE) == 0);
        uint256 breaking = TapeOut.packPolicy(500, 0, 0, true, 0);
        vm.prank(PAYEE);
        bonded.challenge(id, breaking);
        assert(!bonded.isValid(id) && bonded.rewards(PAYEE) == bond);
    }

    function testTriggerBRefundAfterSettleUsesHalfFormula() external {
        uint256 policyId = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        uint256 claimId = claims.file(policyId, payId, 1);
        vm.warp(block.timestamp + 3 days);
        vm.prank(REVIEWER_A);
        claims.review(claimId, true);
        vm.prank(REVIEWER_B);
        claims.review(claimId, true);
        assert(claims.settle(claimId) == 150 * CENT);
        uint256 assets = pool.totalAssets();
        vm.prank(PAYEE);
        require(token.approve(address(vault), 200 * CENT));
        vm.prank(PAYEE);
        vault.refund(payId, 200 * CENT);
        assert(pool.totalAssets() == assets + 100 * CENT);
        assert(vault.reimbursement(payId) == 50 * CENT);
    }

    function testPartialRefundReducesTriggerBInsteadOfKillingIt() external {
        uint256 policyId = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        uint256 claimId = claims.file(policyId, payId, 1);
        vm.warp(block.timestamp + 3 days);
        vm.prank(REVIEWER_A);
        claims.review(claimId, true);
        vm.prank(REVIEWER_B);
        claims.review(claimId, true);
        vm.prank(PAYEE);
        require(token.approve(address(vault), CENT));
        vm.prank(PAYEE);
        vault.refund(payId, CENT);
        assert(claims.settle(claimId) == 149 * CENT);
        assert(pool.locked() <= pool.totalAssets());
    }

    function testReviewClosesSeventyTwoHoursAfterTheRefundWindow() external {
        uint256 policyId = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        uint256 claimId = claims.file(policyId, payId, 1);
        uint256 opens = block.timestamp + 3 days;
        vm.warp(opens + claims.REVIEW_WINDOW());
        vm.prank(REVIEWER_A);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Review window closed"));
        claims.review(claimId, true);
        vm.warp(opens + claims.REVIEW_WINDOW() - 1);
        vm.prank(REVIEWER_A);
        claims.review(claimId, false);
        vm.prank(REVIEWER_C);
        claims.review(claimId, false);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "No payable loss"));
        claims.settle(claimId);
        assert(claims.settledInTerm(policyId) == 0);
    }

    function testPricingChipTimelockDoesNotRepriceLiveCover() external {
        uint256 policyId = fundAndBuy(14000);
        uint32 remaining = cover.policy(policyId).remaining;
        uint256 premium = cover.quote(certificate, 14000);
        vm.prank(PAYEE);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Admin required"));
        cover.proposePricingChip(4);
        vm.prank(PRICING_ADMIN);
        cover.proposePricingChip(4);
        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Pricing timelock"));
        cover.activatePricingChip();
        vm.warp(block.timestamp + 1);
        cover.activatePricingChip();
        assert(cover.pricingChip() == 4);
        assert(cover.quote(certificate, 14000) == 80 && cover.quote(certificate, 14000) != premium);
        assert(cover.policy(policyId).remaining == remaining && cover.policy(policyId).limit == 14000);
    }

    function testBuyRevertsWhilePayoutsAreHalted() external {
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        vm.prank(GUARDIAN);
        pool.pausePayouts();
        require(token.transfer(address(vault), 20e6));
        uint256 premium = cover.quote(certificate, 2000) * CENT;
        require(token.approve(address(cover), premium));
        uint256 treasuryBefore = token.balanceOf(TREASURY);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Payouts paused"));
        cover.buy(vault, certificate, 2000, premium);
        assert(token.balanceOf(TREASURY) == treasuryBefore && cover.policyCount() == 0);
        vm.warp(pool.payoutsHaltedUntil());
        assert(cover.buy(vault, certificate, 2000, premium) == 1);
    }

    function testGuardianPauseExpiresAfterSevenDaysAndCanBeRenewed() external {
        uint256 policyId = fundAndBuy(14000);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Guardian required"));
        pool.pausePayouts();
        vm.prank(GUARDIAN);
        pool.pausePayouts();
        assert(pool.payoutsHalted());
        uint256 assetsBefore = pool.totalAssets();
        require(token.approve(address(pool), 1e6));
        pool.deposit(1e6);
        assert(pool.totalAssets() == assetsBefore + 1e6);
        uint256 payId = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("paused"));
        uint256 claimId = claims.file(policyId, payId, 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Payouts paused"));
        claims.settle(claimId);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Payouts paused"));
        claims.settle(claimId);
        vm.warp(pool.payoutsHaltedUntil());
        assert(!pool.payoutsHalted());
        assert(claims.settle(claimId) == 4e6);
        vm.prank(GUARDIAN);
        pool.pausePayouts();
        assert(pool.payoutsHalted() && pool.locked() <= pool.totalAssets());
    }

    function testFuzzPayoutAndReserves(uint32 requestedLimit, uint16 refundCents) external {
        uint32 limit = requestedLimit % 14000 + 1;
        uint256 refund = uint256(refundCents) % 399;
        uint256 policy = fundAndBuy(limit);
        assert(pool.locked() == uint256(limit) * CENT && pool.locked() <= pool.totalAssets());
        uint256 payId = pay(PAYEE, 500);
        if (refund != 0) {
            vm.prank(PAYEE);
            require(token.approve(address(vault), refund * CENT));
            vm.prank(PAYEE);
            vault.refund(payId, refund * CENT);
        }
        uint256 claim = claims.file(policy, payId, 0);
        vm.expectRevert();
        claims.settle(claim);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("demo evidence"));
        uint256 beforeAssets = pool.totalAssets();
        uint256 beforeVault = token.balanceOf(address(vault));
        uint256 payout = claims.settle(claim);
        uint256 cap = 400 - refund;
        assert(payout == (limit < cap ? limit : cap) * CENT);
        assert(token.balanceOf(address(vault)) == beforeVault + payout);
        assert(pool.locked() == uint256(limit) * CENT - payout);
        assert(pool.totalAssets() == beforeAssets - payout && pool.locked() <= pool.totalAssets());
        vm.expectRevert();
        claims.settle(claim);
        vm.expectRevert();
        pool.payClaim(address(vault), 1);
        if (pool.locked() != 0) {
            uint256 shares = pool.sharesOf(address(this));
            vm.expectRevert();
            pool.withdraw(shares);
            vm.warp(17 days);
            cover.expire(policy);
        }
        assert(pool.locked() == 0);
        pool.withdraw(pool.sharesOf(address(this)));
    }

    function testPostSettlementRefundRestoresAssetsWithoutUnlockingExtraCover() external {
        uint256 policy = fundAndBuy(14000);
        uint256 payId = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("flag"));
        claims.settle(claims.file(policy, payId, 0));
        uint256 assets = pool.totalAssets();
        uint256 reserve = pool.locked();
        uint256 vaultBalance = token.balanceOf(address(vault));
        vm.prank(PAYEE);
        require(token.approve(address(vault), 5e6));
        vm.prank(PAYEE);
        vault.refund(payId, 5e6);
        assert(pool.totalAssets() == assets + 4e6 && pool.locked() == reserve);
        assert(token.balanceOf(address(vault)) == vaultBalance + 1e6);
        assert(vault.reimbursement(payId) == 0);
    }

    function testReleasedAndPrePurchasePaymentsExcluded() external {
        require(token.transfer(address(vault), 10e6));
        uint256 beforePurchase = pay(PAYEE, 200);
        uint256 policy = fundAndBuy(14000);
        vm.expectRevert();
        claims.file(policy, beforePurchase, 0);
        uint256 held = pay(PAYEE, 900);
        assert(vault.payment(held).outcome == CeilingVault.Outcome.Held);
        vault.release(held);
        assert(vault.spent() == 200);
        vault.withdraw(address(this), CENT);
        assert(vault.paymentCount() == held);
        vm.expectRevert();
        claims.file(policy, held, 0);
    }

    function testRefusalSaturatesWithoutTransfer() external {
        uint256 payId = pay(PAYEE, 65536);
        assert(vault.payment(payId).outcome == CeilingVault.Outcome.Held);
        assert(token.balanceOf(PAYEE) == 0 && vault.spent() == 0);
    }

    function testDuplicateAcrossPoliciesAndReserveOverbooking() external {
        uint256 first = fundAndBuy(14000);
        uint256 repeatPremium = cover.quote(certificate, 14000) * CENT;
        require(token.approve(address(cover), repeatPremium));
        vm.expectRevert();
        cover.buy(vault, certificate, 14000, repeatPremium);
        uint256 overlapping = pricedBuy(6000);
        uint256 payId = pay(PAYEE, 500);
        uint256 primary = claims.file(first, payId, 0);
        uint256 duplicate = claims.file(overlapping, payId, 0);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("evidence"));
        claims.settle(primary);
        vm.expectRevert();
        claims.settle(duplicate);
    }

    function testDailyCapsHoldAcrossDayRolls() external {
        require(token.transfer(address(vault), 80e6));
        for (uint256 d; d < 3; ++d) {
            vm.warp(3 days + d * 1 days + 4 hours);
            vault.setAllowed(PAYEE, false);
            assert(paid(pay(PAYEE, 500)));
            assert(vault.payment(pay(PAYEE, 1)).outcome == CeilingVault.Outcome.Refused);
            assert(vault.spent() == 500 && vault.spentNew() == 500);
            vault.setAllowed(PAYEE, true);
            assert(paid(pay(PAYEE, 700)));
            assert(paid(pay(PAYEE, 700)));
            assert(paid(pay(PAYEE, 100)));
            assert(vault.spent() == 2000 && vault.spentNew() == 500);
            assert(vault.payment(pay(PAYEE, 1)).outcome == CeilingVault.Outcome.Refused);
            assert(vault.spent() == 2000 && vault.spentNew() == 500);
        }
    }

    function testFuzzDailyCapResetsEachUtcDay(uint256 seed) external {
        require(token.transfer(address(vault), 200e6));
        for (uint256 d; d < 3; ++d) {
            vm.warp(3 days + d * 1 days + seed % 20 hours);
            uint256 total;
            uint256 fresh;
            for (uint256 i; i < 8; ++i) {
                uint256 random = uint256(keccak256(abi.encode(seed, d, i)));
                bool approved = random % 2 == 0;
                uint256 cents = random % 900 + 1;
                vault.setAllowed(PAYEE, approved);
                uint256 payId = pay(PAYEE, cents);
                if (vault.payment(payId).outcome == CeilingVault.Outcome.Paid) {
                    total += cents;
                    if (!approved) fresh += cents;
                }
            }
            assert(total <= 2000 && fresh <= 500);
            assert(vault.spent() == total && vault.spentNew() == fresh);
        }
    }

    function testFuzzLockedDoesNotExceedAssets(uint96 depositAssets, uint32 requestedLimit) external {
        uint256 assets = uint256(depositAssets) % 80e6 + 30e6;
        require(token.approve(address(pool), assets));
        pool.deposit(assets);
        assert(pool.locked() <= pool.totalAssets());
        uint32 limit = requestedLimit % 14000 + 1;
        if (uint256(limit) * CENT <= pool.freeAssets()) {
            require(token.transfer(address(vault), 10e6));
            require(token.approve(address(cover), cover.quote(certificate, limit) * CENT));
            uint256 policyId = pricedBuy(limit);
            assert(pool.locked() == uint256(limit) * CENT);
            assert(pool.locked() <= pool.totalAssets());
            vm.warp(block.timestamp + 14 days);
            cover.expire(policyId);
            assert(pool.locked() == 0);
            assert(pool.locked() <= pool.totalAssets());
        }
    }

    function testFuzzPayoutNeverExceedsCoverAndOneClaimPerPayment(uint32 requestedLimit, uint8 payments) external {
        uint32 limit = requestedLimit % 14000 + 1;
        uint256 policyId = fundAndBuy(limit);
        uint256 paidOut;
        uint256 n = uint256(payments) % 5;
        uint256 clock = 3 days;
        uint256[] memory ids = new uint256[](5);
        uint256 count;
        for (uint256 i; i < n; ++i) {
            if (vault.spentNew() + 500 > 500) clock += 1 days;
            if (pool.payoutDay() == clock / 1 days && pool.paidToday() >= pool.payoutBaseline() / pool.DAILY_PAYOUT_DIVISOR())
            {
                clock += 1 days;
            }
            vm.warp(clock);
            uint256 payId = pay(PAYEE, 500);
            if (vault.payment(payId).outcome != CeilingVault.Outcome.Paid) continue;
            ids[count++] = payId;
        }
        if (count == 0) return;
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("fuzz-loss"));
        for (uint256 i; i < count; ++i) {
            uint256 payId = ids[i];
            uint256 claimId = claims.file(policyId, payId, 0);
            vm.expectRevert(abi.encodeWithSignature("Error(string)", "Claim already filed or paid"));
            claims.file(policyId, payId, 0);
            if (claims.settledInTerm(policyId) >= claims.MAX_CLAIMS_PER_TERM()) {
                vm.expectRevert(abi.encodeWithSignature("Error(string)", "Term claim cap"));
                claims.settle(claimId);
                break;
            }
            if (cover.policy(policyId).remaining == 0) {
                vm.expectRevert(abi.encodeWithSignature("Error(string)", "No payable loss"));
                claims.settle(claimId);
                break;
            }
            uint256 payout = claims.settle(claimId);
            paidOut += payout;
            assert(payout <= uint256(limit) * CENT);
            assert(paidOut <= uint256(limit) * CENT);
            assert(pool.locked() == uint256(limit) * CENT - paidOut);
            assert(pool.locked() <= pool.totalAssets());
            vm.expectRevert(abi.encodeWithSignature("Error(string)", "Claim already paid or expired"));
            claims.settle(claimId);
        }
    }

    function testOnlyClaimsDeskCanPayFromThePool() external {
        fundAndBuy(14000);
        bytes memory denied = abi.encodeWithSignature("Error(string)", "Claims desk required");
        vm.expectRevert(denied);
        pool.payClaim(address(vault), CENT);
        vm.prank(address(cover));
        vm.expectRevert(denied);
        pool.payClaim(address(vault), CENT);
        vm.prank(address(vault));
        vm.expectRevert(denied);
        pool.payClaim(address(vault), CENT);
        vm.prank(TREASURY);
        vm.expectRevert(denied);
        pool.payClaim(address(vault), CENT);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid agent"));
        vault.setAgent(address(0));
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid recipient"));
        vault.withdraw(address(0), CENT);
    }

    function testPayoutsStayWithinOneCoverLimit() external {
        uint256 policyId = fundAndBuy(14000);
        uint256[3] memory ids;
        for (uint256 i; i < 3; ++i) {
            if (i != 0) vm.warp(block.timestamp + 1 days);
            ids[i] = pay(PAYEE, 500);
            assert(vault.payment(ids[i]).outcome == CeilingVault.Outcome.Paid);
        }
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("evidence"));
        uint256 paidOut;
        for (uint256 i; i < 3; ++i) {
            uint256 payout = claims.settle(claims.file(policyId, ids[i], 0));
            paidOut += payout;
            assert(payout == 4e6);
            assert(paidOut <= 14000 * CENT);
            assert(cover.policy(policyId).remaining == 14000 - paidOut / CENT);
            assert(pool.locked() <= pool.totalAssets());
        }
    }

    function testClaimCapPerTerm() external {
        uint256 policyId = fundAndBuy(14000);
        uint256[8] memory ids;
        for (uint256 i; i < 8; ++i) {
            if (i != 0 && i % 2 == 0) vm.warp(block.timestamp + 1 days);
            ids[i] = pay(PAYEE, 250);
            assert(vault.payment(ids[i]).outcome == CeilingVault.Outcome.Paid);
        }
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("term-cap"));
        for (uint256 i; i < claims.MAX_CLAIMS_PER_TERM(); ++i) {
            uint256 payout = claims.settle(claims.file(policyId, ids[i], 0));
            assert(payout == 150 * CENT);
            assert(pool.locked() <= pool.totalAssets());
        }
        uint256 blocked = claims.file(policyId, ids[7], 0);
        assert(pool.paidToday() < pool.dailyPayoutCap());
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Term claim cap"));
        claims.settle(blocked);
        assert(claims.settledInTerm(policyId) == claims.MAX_CLAIMS_PER_TERM());
        assert(pool.locked() <= pool.totalAssets());
        assert(uint256(cover.policy(policyId).limit - cover.policy(policyId).remaining) * CENT == 7 * 150 * CENT);
    }

    function testPayoutBreakerPausesClaimsOnlyUntilNextUtcDay() external {
        require(token.approve(address(pool), 30e6));
        pool.deposit(20e6);
        require(token.transfer(address(vault), 20e6));
        uint256 policyId = pricedBuy(2000);
        uint256 firstPay = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1 days);
        uint256 secondPay = pay(PAYEE, 500);
        vm.warp(block.timestamp + 1);
        flagPayee(PAYEE, keccak256("breaker"));
        uint256 firstPayout = claims.settle(claims.file(policyId, firstPay, 0));
        assert(firstPayout == 4e6);
        assert(firstPayout > pool.dailyPayoutCap());
        assert(pool.paidToday() == firstPayout);
        assert(pool.locked() <= pool.totalAssets());

        uint256 freeBefore = pool.freeAssets();
        uint256 lockedBefore = pool.locked();
        require(token.approve(address(pool), 5e6));
        pool.deposit(5e6);
        assert(pool.freeAssets() == freeBefore + 5e6 && pool.locked() == lockedBefore);
        uint256 shares = pool.sharesOf(address(this));
        pool.withdraw(shares / 20);
        assert(pool.locked() == lockedBefore && pool.locked() <= pool.totalAssets());
        pricedBuy(100);
        assert(pool.locked() == lockedBefore + 100 * CENT);

        uint256 second = claims.file(policyId, secondPay, 0);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Payout breaker"));
        claims.settle(second);
        assert(pool.paidToday() == firstPayout);
        assert(claims.settledInTerm(policyId) == 1);

        vm.warp(block.timestamp + 1 days);
        uint256 secondPayout = claims.settle(second);
        assert(secondPayout == 4e6);
        assert(pool.paidToday() == secondPayout);
        assert(pool.locked() <= pool.totalAssets());
        assert(firstPayout + secondPayout <= 2000 * CENT);
    }

    function paid(uint256 payId) private view returns (bool) {
        return vault.payment(payId).outcome == CeilingVault.Outcome.Paid;
    }

    function testCreateAddressesMatchNonce() external {
        new CreateProbe().check(factory, 130);
        vm.expectRevert(abi.encodeWithSignature("Error(string)", "Invalid vault"));
        factory.create(address(this), address(0), processor, policyChip);
        CeilingVault second = factory.create(address(this), AGENT, processor, policyChip);
        assert(factory.isVault(address(second)) && second.owner() == address(this) && second.agent() == AGENT);
    }
}

contract Empty {}

contract CreateProbe {
    function check(VaultFactory factory, uint256 count) external {
        uint256 nonce = 1;
        for (uint256 i; i < count; ++i) {
            address predicted = factory.predict(address(this), nonce);
            address child = address(new Empty());
            assert(child == predicted);
            nonce += 1;
        }
    }
}
