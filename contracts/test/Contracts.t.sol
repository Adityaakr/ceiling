// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, TapeOut} from "../src/TapeOut.sol";
import {CeilingVault} from "../src/CeilingVault.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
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

    function circuitInfo(uint256) external pure returns (uint32, uint32, uint32, uint32) {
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
        if (id == 2) {
            uint256 limit = input & 0xfffff;
            result = (limit >> 7) + ((input >> 20 & 1) + (input >> 21 & 1)) * (limit >> 8);
            if (result < 50) result = 50;
        } else {
            uint256 loss = uint16(input);
            uint256 remaining = input >> 17 & 0xfffff;
            if (input >> 37 & 7 == 7 && loss > 100) {
                result = loss - 100;
                if (result > remaining) result = remaining;
            }
        }
        return abi.encodePacked(uint8(result), uint8(result >> 8));
    }
}

contract ContractsTest is TestSupport {
    function setUp() external {
        vm.warp(3 days);
        connect(address(new MockToken()), new ModelChip(), 1, 2, 3);
        certificate = register(1000, 500, 2000, 500, 700);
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
        bonded.withdrawReward(payable(PAYEE));
        assert(PAYEE.balance == bond);
        vm.expectRevert();
        vm.prank(PAYEE);
        bonded.withdrawReward(payable(PAYEE));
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
        flags.flag(PAYEE, 1, keccak256("demo evidence"));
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
        flags.flag(PAYEE, 1, keccak256("flag"));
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
        require(token.approve(address(cover), 20e6));
        vm.expectRevert();
        cover.buy(vault, certificate, 14000);
        uint256 overlapping = cover.buy(vault, certificate, 6000);
        uint256 payId = pay(PAYEE, 500);
        uint256 primary = claims.file(first, payId, 0);
        uint256 duplicate = claims.file(overlapping, payId, 0);
        flags.flag(PAYEE, 1, keccak256("evidence"));
        claims.settle(primary);
        vm.expectRevert();
        claims.settle(duplicate);
    }
}
