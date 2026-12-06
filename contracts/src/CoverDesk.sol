// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, TapeOut, NonReentrant, Stablecoin} from "./TapeOut.sol";
import {CertificateRegistry} from "./CertificateRegistry.sol";
import {CeilingVault} from "./CeilingVault.sol";
import {VaultFactory} from "./VaultFactory.sol";
import {CoverPool} from "./CoverPool.sol";

interface IOpenClaims {
    function hasOpenClaim(uint256 policyId) external view returns (bool);
}

contract CoverDesk is NonReentrant {
    struct Policy {
        CeilingVault vault;
        bytes32 certId;
        uint64 start;
        uint64 end;
        uint32 limit;
        uint32 remaining;
        uint256 firstPayId;
    }

    uint256 public constant TERM = 7 days;
    uint256 public constant CLAIM_WINDOW = 7 days;
    uint256 public constant PRICING_TIMELOCK = 48 hours;
    uint256 public constant PROPOSAL_GRACE = 7 days;
    CertificateRegistry public immutable registry;
    VaultFactory public immutable factory;
    CoverPool public immutable pool;
    address public immutable treasury;
    address public immutable admin;
    uint256 public pricingChip;
    uint256 public proposedPricingChip;
    uint64 public pricingChipReadyAt;
    uint256 public policyCount;
    mapping(uint256 => Policy) private policies;

    event Bought(
        uint256 indexed policyId, address indexed vault, bytes32 indexed certId, uint32 limit, uint256 premium
    );
    event Expired(uint256 indexed policyId, uint32 unlocked);
    event PricingChipProposed(uint256 indexed pricingChip, uint64 readyAt);
    event PricingChipActivated(uint256 indexed pricingChip);
    event PricingChipCancelled(uint256 indexed pricingChip);

    constructor(
        CertificateRegistry registry_,
        VaultFactory factory_,
        CoverPool pool_,
        address treasury_,
        address admin_,
        uint256 pricingChip_
    ) {
        require(
            treasury_ != address(0) && admin_ != address(0) && admin_ != msg.sender && pricingChip_ != 0
                && factory_.implementation().pool() == pool_,
            "Invalid cover desk"
        );
        registry = registry_;
        factory = factory_;
        pool = pool_;
        treasury = treasury_;
        admin = admin_;
        pricingChip = pricingChip_;
    }

    /// Queue a replacement pricing chip. Live policies are unaffected; quote uses it only after activation.
    function proposePricingChip(uint256 id) external {
        require(msg.sender == admin, "Admin required");
        (uint32 nIn, uint32 nOut, uint32 nState,) = registry.processor().circuitInfo(id);
        require(id != pricingChip && nIn == 22 && nOut == 16 && nState == 0, "Invalid pricing chip");
        proposedPricingChip = id;
        pricingChipReadyAt = uint64(block.timestamp + PRICING_TIMELOCK);
        emit PricingChipProposed(id, pricingChipReadyAt);
    }

    function cancelPricingChip() external {
        require(msg.sender == admin && proposedPricingChip != 0, "No pricing proposal");
        uint256 id = proposedPricingChip;
        proposedPricingChip = 0;
        pricingChipReadyAt = 0;
        emit PricingChipCancelled(id);
    }

    function activatePricingChip() external {
        require(
            proposedPricingChip != 0 && block.timestamp >= pricingChipReadyAt
                && block.timestamp < uint256(pricingChipReadyAt) + PROPOSAL_GRACE,
            "Pricing timelock"
        );
        pricingChip = proposedPricingChip;
        proposedPricingChip = 0;
        pricingChipReadyAt = 0;
        emit PricingChipActivated(pricingChip);
    }

    function policy(uint256 policyId) external view returns (Policy memory) {
        return policies[policyId];
    }

    function quote(bytes32 certId, uint32 limit) public view returns (uint256 premiumCents) {
        require(registry.isValid(certId), "Invalid certificate");
        CertificateRegistry.Limits memory limits = registry.get(certId).limits;
        require(limit != 0 && limit <= 7 * uint256(limits.capDay), "Invalid cover limit");
        uint256 inputs = limit;
        if (uint256(limits.capDayNew) * 4 > limits.capDay) inputs |= 1 << 20;
        if (limits.holdAbove >= limits.capTx) inputs |= 1 << 21;
        premiumCents = TapeOut.eval(registry.processor(), pricingChip, inputs, 3, 16);
        require(premiumCents != 0, "Invalid premium");
    }

    function buy(CeilingVault vault, bytes32 certId, uint32 limit) external nonReentrant returns (uint256 policyId) {
        return _buy(vault, certId, limit, type(uint256).max);
    }

    function buy(CeilingVault vault, bytes32 certId, uint32 limit, uint256 maxPremium)
        external
        nonReentrant
        returns (uint256 policyId)
    {
        return _buy(vault, certId, limit, maxPremium);
    }

    function _buy(CeilingVault vault, bytes32 certId, uint32 limit, uint256 maxPremium)
        private
        returns (uint256 policyId)
    {
        require(!pool.payoutsHalted(), "Payouts paused");
        CertificateRegistry.Certificate memory cert = registry.get(certId);
        require(
            factory.isVault(address(vault)) && cert.vaultCodehash == address(vault).codehash
                && vault.processor() == registry.processor() && vault.circuitId() == cert.circuitId,
            "Vault mismatch"
        );
        uint256 premium = quote(certId, limit) * Stablecoin.CENT;
        require(premium <= maxPremium, "Premium too high");
        uint256 reserve = uint256(limit) * Stablecoin.CENT;
        require(reserve <= pool.freeAssets(), "Insufficient capital");
        policyId = ++policyCount;
        policies[policyId] = Policy(
            vault,
            certId,
            uint64(block.timestamp),
            uint64(block.timestamp + TERM),
            limit,
            limit,
            vault.paymentCount() + 1
        );
        uint256 treasuryFee = premium * 15 / 100;
        emit Bought(policyId, address(vault), certId, limit, premium);
        Stablecoin.pull(pool.token(), msg.sender, treasury, treasuryFee);
        Stablecoin.pull(pool.token(), msg.sender, address(pool), premium - treasuryFee);
        pool.lock(reserve, premium - treasuryFee);
    }

    function expire(uint256 policyId) external {
        Policy storage item = policies[policyId];
        require(item.end != 0 && block.timestamp >= item.end + CLAIM_WINDOW, "Policy reserve still active");
        require(!IOpenClaims(pool.claimsDesk()).hasOpenClaim(policyId), "Unsettled claims");
        uint32 remaining = item.remaining;
        require(remaining != 0, "No reserve to release");
        item.remaining = 0;
        emit Expired(policyId, remaining);
        pool.unlock(uint256(remaining) * Stablecoin.CENT);
    }

    function consume(uint256 policyId, uint32 cents) external {
        require(msg.sender == pool.claimsDesk(), "Claims desk required");
        policies[policyId].remaining -= cents;
    }
}
