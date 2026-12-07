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
        uint64 filedAt;
        uint32 paidCents;
        uint8 trigger;
        uint8 approvals;
        uint8 rejections;
        bytes32 sealedRef;
    }

    uint256 public constant MAX_CLAIMS_PER_TERM = 7;
    uint256 public constant FILING_WINDOW = 1 days;
    uint256 public constant REFUND_WINDOW = 3 days;
    uint256 public constant REVIEW_WINDOW = 72 hours;
    CoverDesk public immutable cover;
    FlagRegistry public immutable flags;
    uint256 public immutable claimsChip;
    address public immutable reviewerA;
    address public immutable reviewerB;
    address public immutable reviewerC;
    uint256 public claimCount;
    mapping(uint256 => Claim) public claims;
    mapping(address => mapping(uint256 => bool)) public paid;
    mapping(uint256 => mapping(uint256 => uint256)) public filed;
    mapping(uint256 => uint256) public settledInTerm;
    mapping(uint256 => mapping(address => bool)) public voted;
    mapping(uint256 => uint256[]) private claimsByPolicy;

    event Filed(uint256 indexed claimId, uint256 indexed policyId, uint256 indexed payId, bytes32 sealedRef);
    event Reviewed(uint256 indexed claimId, address indexed reviewer, bool approved);
    event Settled(uint256 indexed claimId, uint256 payout);

    constructor(
        CoverDesk cover_,
        FlagRegistry flags_,
        uint256 claimsChip_,
        address reviewerA_,
        address reviewerB_,
        address reviewerC_
    ) {
        require(
            reviewerA_ != address(0) && reviewerB_ != address(0) && reviewerC_ != address(0)
                && reviewerA_ != reviewerB_ && reviewerB_ != reviewerC_ && reviewerA_ != reviewerC_,
            "Invalid reviewers"
        );
        cover = cover_;
        flags = flags_;
        claimsChip = claimsChip_;
        reviewerA = reviewerA_;
        reviewerB = reviewerB_;
        reviewerC = reviewerC_;
    }

    function isReviewer(address who) public view returns (bool) {
        return who == reviewerA || who == reviewerB || who == reviewerC;
    }

    function file(uint256 policyId, uint256 payId, uint8 trigger) external returns (uint256 claimId) {
        return file(policyId, payId, trigger, bytes32(0));
    }

    /// `sealedRef` is an optional TAP-12 commitment id. Zero means the filing has no sealed record.
    function file(uint256 policyId, uint256 payId, uint8 trigger, bytes32 sealedRef)
        public
        returns (uint256 claimId)
    {
        CoverDesk.Policy memory policy = cover.policy(policyId);
        CeilingVault.Record memory record = policy.vault.payment(payId);
        require(
            trigger <= 1 && address(policy.vault) != address(0) && msg.sender == policy.vault.owner(),
            "Vault owner required"
        );
        require(
            record.outcome == CeilingVault.Outcome.Paid && inTerm(policy, record, payId)
                && block.timestamp < policy.end + cover.CLAIM_WINDOW(),
            "Payment outside cover"
        );
        require(!record.approved, "Allowlisted payee excluded");
        if (trigger == 1) {
            require(block.timestamp <= uint256(record.timestamp) + FILING_WINDOW, "Filing window closed");
        }
        require(filed[policyId][payId] == 0 && !paid[address(policy.vault)][payId], "Claim already filed or paid");
        claimId = ++claimCount;
        claims[claimId] = Claim(policyId, payId, uint64(block.timestamp), 0, trigger, 0, 0, sealedRef);
        filed[policyId][payId] = claimId;
        claimsByPolicy[policyId].push(claimId);
        emit Filed(claimId, policyId, payId, sealedRef);
    }

    /// Approve or reject a trigger B claim. Two matching votes decide. The payout amount is not an argument.
    function review(uint256 claimId, bool ok) external {
        require(isReviewer(msg.sender), "Reviewer required");
        Claim storage claim = claims[claimId];
        require(claim.trigger == 1 && claim.policyId != 0, "Trigger B required");
        require(!voted[claimId][msg.sender] && claim.approvals < 2 && claim.rejections < 2, "Already reviewed");
        uint256 paidAt = cover.policy(claim.policyId).vault.payment(claim.payId).timestamp;
        uint256 opens = paidAt + REFUND_WINDOW;
        require(block.timestamp >= opens && block.timestamp < opens + REVIEW_WINDOW, "Review window closed");
        voted[claimId][msg.sender] = true;
        if (ok) claim.approvals += 1;
        else claim.rejections += 1;
        emit Reviewed(claimId, msg.sender, ok);
    }

    function settle(uint256 claimId) external nonReentrant returns (uint256 payout) {
        Claim storage claim = claims[claimId];
        require(claim.policyId != 0, "Unknown claim");
        CoverDesk.Policy memory policy = cover.policy(claim.policyId);
        address vault = address(policy.vault);
        require(!paid[vault][claim.payId], "Claim already paid or expired");
        require(settledInTerm[claim.policyId] < MAX_CLAIMS_PER_TERM, "Term claim cap");
        CeilingVault.Record memory record = policy.vault.payment(claim.payId);
        uint256 cents = TapeOut.eval(cover.registry().processor(), claimsChip, chipInput(claim, policy, record), 6, 16);
        uint256 loss = (record.amount - record.refunded) / Stablecoin.CENT;
        require(cents != 0 && cents <= policy.remaining && cents <= loss, "No payable loss");
        if (claim.trigger == 1) require(cents <= loss >> 1, "No payable loss");
        claim.paidCents = uint32(cents);
        paid[vault][claim.payId] = true;
        settledInTerm[claim.policyId] += 1;
        payout = cents * Stablecoin.CENT;
        emit Settled(claimId, payout);
        cover.consume(claim.policyId, uint32(cents));
        policy.vault.recordPayout(claim.payId, payout, claim.trigger == 1);
        cover.pool().payClaim(vault, payout);
    }

    /// A filed claim that can still be paid. Filing is the only deadline; settlement can be retried later.
    function hasOpenClaim(uint256 policyId) external view returns (bool) {
        uint256[] storage ids = claimsByPolicy[policyId];
        for (uint256 i; i < ids.length; ++i) {
            if (_open(ids[i])) return true;
        }
        return false;
    }

    function _open(uint256 claimId) private view returns (bool) {
        Claim storage claim = claims[claimId];
        if (claim.paidCents != 0) return false;
        CoverDesk.Policy memory policy = cover.policy(claim.policyId);
        if (paid[address(policy.vault)][claim.payId]) return false;
        CeilingVault.Record memory record = policy.vault.payment(claim.payId);
        if (record.refunded >= record.amount) return false;
        if (claim.trigger == 1) {
            if (claim.rejections >= 2) return false;
            if (claim.approvals >= 2) return true;
            return block.timestamp < uint256(record.timestamp) + REFUND_WINDOW + REVIEW_WINDOW;
        }
        uint256 flagged = flags.flaggedAt(record.payee);
        if (flagged > uint256(record.timestamp) && flagged <= uint256(record.timestamp) + 7 days) return true;
        return block.timestamp <= uint256(record.timestamp) + 7 days;
    }

    function chipInput(Claim storage claim, CoverDesk.Policy memory policy, CeilingVault.Record memory record)
        private
        view
        returns (uint256 inputs)
    {
        uint256 loss = (record.amount - record.refunded) / Stablecoin.CENT;
        uint256 flagged = flags.flaggedAt(record.payee);
        inputs = loss | (uint256(claim.trigger) << 16) | (uint256(policy.remaining) << 17);
        if (record.outcome == CeilingVault.Outcome.Paid) inputs |= 1 << 37;
        if (inTerm(policy, record, claim.payId)) inputs |= 1 << 38;
        if (flagged > uint256(record.timestamp) && flagged <= uint256(record.timestamp) + 7 days) inputs |= 1 << 39;
        if (!record.approved) inputs |= 1 << 40;
        if (uint256(claim.filedAt) <= uint256(record.timestamp) + FILING_WINDOW) inputs |= 1 << 41;
        if (block.timestamp >= uint256(record.timestamp) + REFUND_WINDOW && record.refunded < record.amount) {
            inputs |= 1 << 42;
        }
        if (claim.approvals >= 2) inputs |= 1 << 43;
        if (claim.trigger == 0) require(inputs & (7 << 37) == 7 << 37, "No payable loss");
        if (claim.trigger == 1) {
            require(
                inputs & (1 << 37) != 0 && inputs & (1 << 38) != 0 && inputs & (1 << 40) != 0
                    && inputs & (1 << 41) != 0 && inputs & (1 << 42) != 0 && inputs & (1 << 43) != 0,
                "No payable loss"
            );
        }
    }

    function inTerm(CoverDesk.Policy memory policy, CeilingVault.Record memory record, uint256 payId)
        private
        pure
        returns (bool)
    {
        return payId >= policy.firstPayId && record.timestamp >= policy.start && record.timestamp < policy.end;
    }
}
