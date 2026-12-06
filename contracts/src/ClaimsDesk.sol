// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {TapeOut, NonReentrant, Stablecoin} from "./TapeOut.sol";
import {CeilingVault} from "./CeilingVault.sol";
import {CoverDesk} from "./CoverDesk.sol";
import {FlagRegistry} from "./FlagRegistry.sol";

contract ClaimsDesk is NonReentrant {
    struct Claim {
        uint256 policyId;
        uint256 payId;
        uint32 paidCents;
    }

    uint256 public constant MAX_CLAIMS_PER_TERM = 7;
    CoverDesk public immutable cover;
    FlagRegistry public immutable flags;
    uint256 public immutable claimsChip;
    uint256 public claimCount;
    mapping(uint256 => Claim) public claims;
    mapping(address => mapping(uint256 => bool)) public paid;
    mapping(uint256 => mapping(uint256 => uint256)) public filed;
    mapping(uint256 => uint256) public settledInTerm;

    event Filed(uint256 indexed claimId, uint256 indexed policyId, uint256 indexed payId);
    event Settled(uint256 indexed claimId, uint256 payout);

    constructor(CoverDesk cover_, FlagRegistry flags_, uint256 claimsChip_) {
        cover = cover_;
        flags = flags_;
        claimsChip = claimsChip_;
    }

    function file(uint256 policyId, uint256 payId, uint8 trigger) external returns (uint256 claimId) {
        CoverDesk.Policy memory policy = cover.policy(policyId);
        require(
            trigger == 0 && address(policy.vault) != address(0) && msg.sender == policy.vault.owner(),
            "Vault owner and flagged trigger required"
        );
        CeilingVault.Record memory record = policy.vault.payment(payId);
        require(
            record.outcome == CeilingVault.Outcome.Paid && inTerm(policy, record, payId)
                && block.timestamp < policy.end + cover.CLAIM_WINDOW(),
            "Payment outside cover"
        );
        require(filed[policyId][payId] == 0 && !paid[address(policy.vault)][payId], "Claim already filed or paid");
        claimId = ++claimCount;
        claims[claimId] = Claim(policyId, payId, 0);
        filed[policyId][payId] = claimId;
        emit Filed(claimId, policyId, payId);
    }

    function settle(uint256 claimId) external nonReentrant returns (uint256 payout) {
        Claim storage claim = claims[claimId];
        require(claim.policyId != 0, "Unknown claim");
        CoverDesk.Policy memory policy = cover.policy(claim.policyId);
        address vault = address(policy.vault);
        require(
            !paid[vault][claim.payId] && block.timestamp < policy.end + cover.CLAIM_WINDOW(),
            "Claim already paid or expired"
        );
        require(settledInTerm[claim.policyId] < MAX_CLAIMS_PER_TERM, "Term claim cap");
        CeilingVault.Record memory record = policy.vault.payment(claim.payId);
        uint256 flagged = flags.flaggedAt(record.payee);
        uint256 loss = (record.amount - record.refunded) / Stablecoin.CENT;
        uint256 inputs = loss | (uint256(policy.remaining) << 17);
        if (record.outcome == CeilingVault.Outcome.Paid) inputs |= 1 << 37;
        if (inTerm(policy, record, claim.payId)) inputs |= 1 << 38;
        if (flagged != 0 && flagged <= record.timestamp + 7 days) inputs |= 1 << 39;
        if (!record.approved) inputs |= 1 << 40;
        if (block.timestamp <= record.timestamp + 1 days) inputs |= 1 << 41;
        if (block.timestamp >= record.timestamp + 3 days && record.refunded == 0) inputs |= 1 << 42;
        uint256 cents = TapeOut.eval(cover.registry().processor(), claimsChip, inputs, 6, 16);
        require(
            cents != 0 && cents <= policy.remaining && cents <= loss && inputs & (7 << 37) == 7 << 37, "No payable loss"
        );
        claim.paidCents = uint32(cents);
        paid[vault][claim.payId] = true;
        settledInTerm[claim.policyId] += 1;
        payout = cents * Stablecoin.CENT;
        emit Settled(claimId, payout);
        cover.consume(claim.policyId, uint32(cents));
        policy.vault.recordPayout(claim.payId, payout);
        cover.pool().payClaim(vault, payout);
    }

    function inTerm(CoverDesk.Policy memory policy, CeilingVault.Record memory record, uint256 payId)
        private
        pure
        returns (bool)
    {
        return payId >= policy.firstPayId && record.timestamp >= policy.start && record.timestamp < policy.end;
    }
}
