// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {LocalScript} from "./Deploy.s.sol";
import {CeilingVault} from "../src/CeilingVault.sol";
import {CoverPool} from "../src/CoverPool.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
import {CoverDesk} from "../src/CoverDesk.sol";
import {ClaimsDesk} from "../src/ClaimsDesk.sol";
import {IUSDT0} from "../src/TapeOut.sol";

interface DemoToken is IUSDT0 {
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

contract Rehearse is LocalScript {
    uint32 private constant LIMIT = 14_000;
    uint256 private constant CENT = 10_000;

    function run() external localOnly returns (CeilingVault vault, uint256 policyId, uint256 claimId) {
        CoverPool pool = CoverPool(vm.envAddress("CEILING_POOL"));
        CoverDesk cover = CoverDesk(pool.coverDesk());
        ClaimsDesk claims = ClaimsDesk(pool.claimsDesk());
        (address owner, uint256 ownerKey) = actor("OWNER");
        (address agent, uint256 agentKey) = actor("AGENT");
        address payee = vm.envAddress("CEILING_DEMO_PAYEE");
        require(claims.flags().flaggers(owner) && payee != owner && payee != agent, "Invalid demo actors");

        bytes32 certId;
        broadcast(owner, ownerKey);
        certId = register(cover.registry(), cover.factory().vaultCodehash(), owner);
        (vault, policyId) = insure(pool, cover, certId, owner, agent);
        vm.stopBroadcast();

        uint256 payId = cover.policy(policyId).firstPayId;
        require(vault.paymentCount() <= payId + 1, "Demo vault has additional payments");
        broadcast(agent, agentKey);
        if (vault.paymentCount() < payId) vault.pay(payee, 5_010_000, "refused");
        require(vault.payment(payId).outcome == CeilingVault.Outcome.Refused, "Demo payment was not refused");
        if (vault.paymentCount() == payId) vault.pay(payee, 5e6, "demo payment");
        vm.stopBroadcast();
        ++payId;
        require(
            vault.payment(payId).outcome == CeilingVault.Outcome.Paid && vault.payment(payId).payee == payee,
            "Demo payment failed"
        );

        vm.warp(block.timestamp + 1);
        confirmFlag(claims, payee);
        broadcast(owner, ownerKey);
        claimId = claims.filed(policyId, payId);
        if (claimId == 0) claimId = claims.file(policyId, payId, 0);
        if (!claims.paid(address(vault), payId)) require(claims.settle(claimId) == 4e6, "Unexpected demo payout");
        vm.stopBroadcast();
    }

    function confirmFlag(ClaimsDesk claims, address payee) private {
        (address owner, uint256 ownerKey) = actor("OWNER");
        bytes32 evidence = vm.envBytes32("CEILING_DEMO_EVIDENCE");
        broadcast(owner, ownerKey);
        if (!claims.flags().confirmed(payee, owner)) {
            claims.flags().flag(payee, claims.flags().SOURCE_DESK(), evidence);
        }
        vm.stopBroadcast();
        (address flagger2, uint256 flagger2Key) = actor("FLAGGER_2");
        broadcast(flagger2, flagger2Key);
        if (!claims.flags().confirmed(payee, flagger2)) {
            claims.flags().flag(payee, claims.flags().SOURCE_DESK(), evidence);
        }
        vm.stopBroadcast();
        require(claims.flags().flaggedAt(payee) != 0, "Flag not confirmed");
    }

    function register(CertificateRegistry registry, bytes32 vaultCodehash, address owner)
        private
        returns (bytes32 certId)
    {
        require(registry.prover() == owner, "Use the configured prover as the demo owner");
        uint256 policyChip = vm.envUint("CEILING_POLICY_CHIP");
        checkShape(registry.processor(), policyChip, 54, 2);
        CertificateRegistry.Certificate memory cert = CertificateRegistry.Certificate({
            circuitId: policyChip,
            netlistHash: keccak256(registry.processor().netlist(policyChip)),
            vaultCodehash: vaultCodehash,
            jsonHash: vm.envBytes32("CEILING_CERT_JSON_HASH"),
            limits: CertificateRegistry.Limits(1500, 500, 2000, 500, 1000, 0, 24)
        });
        certId = registry.certificateId(cert);
        if (!registry.isValid(certId)) registry.register{value: registry.bounty()}(cert, "");
    }

    function insure(CoverPool pool, CoverDesk cover, bytes32 certId, address owner, address agent)
        private
        returns (CeilingVault vault, uint256 policyId)
    {
        DemoToken token = DemoToken(pool.token());
        address existingVault = vm.envOr("CEILING_VAULT", address(0));
        policyId = vm.envOr("CEILING_POLICY_ID", uint256(0));
        if (pool.sharesOf(owner) == 0) {
            require(token.approve(address(pool), 200e6), "Pool approval failed");
            pool.deposit(200e6);
        }
        if (existingVault == address(0)) {
            vault =
                cover.factory().create(owner, agent, cover.registry().processor(), vm.envUint("CEILING_POLICY_CHIP"));
        } else {
            vault = CeilingVault(existingVault);
            require(
                cover.factory().isVault(existingVault) && vault.owner() == owner && vault.agent() == agent,
                "Existing vault configuration differs"
            );
        }
        if (policyId == 0) {
            if (token.balanceOf(address(vault)) == 0) {
                require(token.transfer(address(vault), 20e6), "Vault seed failed");
            }
            uint256 premium = cover.quote(certId, LIMIT) * CENT;
            require(token.approve(address(cover), premium), "Premium approval failed");
            policyId = cover.buy(vault, certId, LIMIT, premium);
        } else {
            CoverDesk.Policy memory policy = cover.policy(policyId);
            require(
                policy.vault == vault && policy.certId == certId && policy.limit == LIMIT, "Existing policy differs"
            );
        }
    }
}
