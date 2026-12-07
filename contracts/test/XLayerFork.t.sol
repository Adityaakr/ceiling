// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, TapeOut} from "../src/TapeOut.sol";
import {CeilingVault} from "../src/CeilingVault.sol";
import {TestSupport, Token} from "./TestSupport.sol";

interface LiveProcessor is IProcessor {
    function transistors() external view returns (address);
    function TAPEOUT_FEE() external view returns (uint256);
    function tapeout(bytes calldata netlist, uint32 nIn, uint32 nOut) external payable returns (uint256);
}

interface Transistors {
    function protocolFee() external view returns (uint256);
    function mintPrice() external view returns (uint256);
    function mint(uint256 id, uint256 amount) external payable;
}

contract XLayerForkTest is TestSupport {
    LiveProcessor private constant LATCH = LiveProcessor(0x3728a5dfE596F6bF7309cA911e61ecaC9b0b6813);
    Token private constant USDT0 = Token(0x779Ded0c9e1022225f8E0630b35a9b54bE713736);
    Token private constant BEM = Token(0x60e62Efa9405d6873C5deaBD4E6CC91c25363952);

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function testForkLiveProcessorAndUSDT0() external {
        vm.skip(block.chainid != 196);
        assert(TapeOut.eval(LATCH, 1, 0x7e, 1, 1) == 1);
        assert(TapeOut.eval(LATCH, 1, 0x7f, 1, 1) == 0);
        fundForkBalance(USDT0, address(this), 1e6);
        require(USDT0.transfer(PAYEE, 1e6));
        assert(USDT0.balanceOf(PAYEE) == 1e6);
    }

    function testForkCeilingPurchaseAndClaim() external {
        vm.skip(block.chainid != 196);
        bytes memory policy = netlist("CEILING_POLICY_HEX");
        bytes memory pricing = netlist("CEILING_PRICING_HEX");
        bytes memory claim = netlist("CEILING_CLAIMS_HEX");
        uint256 policyId = tapeOut(policy, 54, 2, pricing.length + claim.length);
        uint256 pricingId = publish(pricing, 22, 16);
        uint256 claimsId = publish(claim, 44, 16);
        connect(address(USDT0), LATCH, policyId, pricingId, claimsId);
        fundForkBalance(USDT0, address(this), 250e6);
        certificate = register(1500, 500, 2000, 500, 1000);
        assert(cover.quote(certificate, 14000) == 109);
        uint256 purchased = fundAndBuy(14000);
        uint256 refused = pay(PAYEE, 501);
        assert(vault.payment(refused).outcome == CeilingVault.Outcome.Refused);
        uint256 oversized = pay(PAYEE, 500000);
        assert(vault.payment(oversized).outcome != CeilingVault.Outcome.Paid);
        uint256 successful = pay(PAYEE, 500);
        assert(vault.payment(successful).outcome == CeilingVault.Outcome.Paid);
        assert(token.balanceOf(PAYEE) == 5e6);
        vm.warp(block.timestamp + 1);
        flags.flag(PAYEE, 2, keccak256("fork-only staged loss"));
        vm.prank(FLAGGER_B);
        flags.flag(PAYEE, 2, keccak256("fork-only staged loss"));
        uint256 filedClaim = claims.file(purchased, successful, 0);
        assert(claims.settle(filedClaim) == 4e6);
        assert(token.balanceOf(address(vault)) == 29e6 && pool.locked() == 136e6);
        assert(pool.totalAssets() == 196_926_500);
    }

    function netlist(string memory variableName) private view returns (bytes memory) {
        string memory hexNetlist = vm.envOr(variableName, string(""));
        require(bytes(hexNetlist).length > 2, "Set the compiled Ceiling netlist environment variables");
        return vm.parseBytes(hexNetlist);
    }

    function tapeOut(bytes memory policy, uint32 inputs, uint32 outputs, uint256 otherBytes) private returns (uint256) {
        Transistors transistors = Transistors(LATCH.transistors());
        uint256 gates = (policy.length + otherBytes) / 7;
        uint256 fee = transistors.protocolFee() + gates * transistors.mintPrice();
        vm.deal(address(this), 1 ether);
        fundForkBalance(BEM, address(this), fee);
        require(BEM.approve(address(transistors), fee));
        transistors.mint(0, gates);
        return publish(policy, inputs, outputs);
    }

    function publish(bytes memory chip, uint32 inputs, uint32 outputs) private returns (uint256 id) {
        require(chip.length % 7 == 0, "Expected NAND records");
        id = LATCH.tapeout{value: LATCH.TAPEOUT_FEE()}(chip, inputs, outputs);
        assert(keccak256(LATCH.netlist(id)) == keccak256(chip));
    }

    function fundForkBalance(Token asset, address account, uint256 amount) private {
        vm.record();
        asset.balanceOf(account);
        (bytes32[] memory reads,) = vm.accesses(address(asset));
        for (uint256 i; i < reads.length; ++i) {
            bytes32 previous = vm.load(address(asset), reads[i]);
            // Proxy implementation and role slots do not contain this account's existing balance.
            if (uint256(previous) != asset.balanceOf(account)) continue;
            vm.store(address(asset), reads[i], bytes32(amount));
            if (asset.balanceOf(account) == amount) return;
            vm.store(address(asset), reads[i], previous);
        }
        revert("Unable to locate the fork balance slot");
    }
}
