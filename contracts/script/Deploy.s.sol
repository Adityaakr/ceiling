// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor} from "../src/TapeOut.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {CoverPool} from "../src/CoverPool.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
import {CoverDesk} from "../src/CoverDesk.sol";
import {ClaimsDesk} from "../src/ClaimsDesk.sol";
import {FlagRegistry} from "../src/FlagRegistry.sol";

interface ScriptVm {
    function envUint(string calldata) external view returns (uint256);
    function envAddress(string calldata) external view returns (address);
    function envBytes32(string calldata) external view returns (bytes32);
    function envOr(string calldata, address) external view returns (address);
    function envOr(string calldata, uint256) external view returns (uint256);
    function addr(uint256) external pure returns (address);
    function startBroadcast(uint256) external;
    function startBroadcast(address) external;
    function stopBroadcast() external;
    function rpc(string calldata, string calldata) external returns (bytes memory);
    function warp(uint256) external;
}

abstract contract LocalScript {
    ScriptVm internal constant vm = ScriptVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    modifier localOnly() {
        require(block.chainid == 196 && vm.rpc("anvil_nodeInfo", "[]").length != 0, "Use a local X Layer Anvil fork");
        _;
    }

    function actor(string memory role) internal view returns (address account, uint256 key) {
        key = vm.envOr(string.concat("CEILING_", role, "_KEY"), uint256(0));
        account = key == 0 ? vm.envAddress(string.concat("CEILING_", role)) : vm.addr(key);
    }

    function broadcast(address account, uint256 key) internal {
        if (key == 0) vm.startBroadcast(account);
        else vm.startBroadcast(key);
    }

    function checkShape(IProcessor processor, uint256 chip, uint32 inputBits, uint32 outputBits) internal view {
        (uint32 nIn, uint32 nOut, uint32 nState, uint32 gates) = processor.circuitInfo(chip);
        require(nIn == inputBits && nOut == outputBits && nState == 0 && gates != 0, "Wrong chip dimensions");
    }
}

contract Deploy is LocalScript {
    struct Settings {
        address token;
        IProcessor processor;
        uint256 pricingChip;
        uint256 claimsChip;
        address treasury;
        address prover;
        address flagger;
        address flagger2;
        address reviewerA;
        address reviewerB;
        address reviewerC;
        uint256 bounty;
    }

    function run() external localOnly returns (CoverPool pool, CoverDesk cover, ClaimsDesk claims) {
        Settings memory settings = Settings({
            token: vm.envAddress("CEILING_USDT0"),
            processor: IProcessor(vm.envAddress("CEILING_PROCESSOR")),
            pricingChip: vm.envUint("CEILING_PRICING_CHIP"),
            claimsChip: vm.envUint("CEILING_CLAIMS_CHIP"),
            treasury: vm.envAddress("CEILING_TREASURY"),
            prover: vm.envAddress("CEILING_PROVER"),
            flagger: vm.envAddress("CEILING_FLAGGER"),
            flagger2: vm.envAddress("CEILING_FLAGGER_2"),
            reviewerA: vm.envAddress("CEILING_REVIEWER_A"),
            reviewerB: vm.envAddress("CEILING_REVIEWER_B"),
            reviewerC: vm.envAddress("CEILING_REVIEWER_C"),
            bounty: vm.envOr("CEILING_CERT_BOND", uint256(0))
        });
        checkShape(settings.processor, settings.pricingChip, 22, 16);
        checkShape(settings.processor, settings.claimsChip, 44, 16);

        (address deployer, uint256 key) = actor("DEPLOYER");
        address guardian = vm.envAddress("CEILING_GUARDIAN");
        address flagOwner = vm.envAddress("CEILING_FLAG_OWNER");
        address pricingAdmin = vm.envAddress("CEILING_PRICING_ADMIN");
        assertRoles(
            deployer, guardian, flagOwner, pricingAdmin, settings.reviewerA, settings.reviewerB, settings.reviewerC
        );
        address existing = vm.envOr("CEILING_POOL", address(0));
        if (existing != address(0)) {
            pool = CoverPool(existing);
            cover = CoverDesk(pool.coverDesk());
            claims = ClaimsDesk(pool.claimsDesk());
            require(
                pool.token() == settings.token && pool.guardian() == guardian && cover.pool() == pool
                    && claims.cover() == cover && cover.registry().processor() == settings.processor
                    && cover.registry().prover() == settings.prover && cover.registry().bounty() == settings.bounty
                    && cover.treasury() == settings.treasury && cover.pricingChip() == settings.pricingChip
                    && claims.claimsChip() == settings.claimsChip && claims.flags().flaggers(settings.flagger)
                    && claims.flags().flaggers(settings.flagger2) && claims.flags().owner() == flagOwner
                    && cover.admin() == pricingAdmin && claims.reviewerA() == settings.reviewerA
                    && claims.reviewerB() == settings.reviewerB && claims.reviewerC() == settings.reviewerC,
                "Existing deployment configuration differs"
            );
            return (pool, cover, claims);
        }
        broadcast(deployer, key);
        pool = new CoverPool(settings.token, guardian);
        VaultFactory factory = new VaultFactory(pool);
        CertificateRegistry registry = new CertificateRegistry(settings.processor, settings.prover, settings.bounty);
        cover = new CoverDesk(registry, factory, pool, settings.treasury, pricingAdmin, settings.pricingChip);
        address[] memory flaggers = new address[](2);
        flaggers[0] = settings.flagger;
        flaggers[1] = settings.flagger2;
        FlagRegistry flags = new FlagRegistry(flagOwner, flaggers);
        claims = new ClaimsDesk(
            cover, flags, settings.claimsChip, settings.reviewerA, settings.reviewerB, settings.reviewerC
        );
        pool.configure(address(cover), address(claims));
        vm.stopBroadcast();
    }

    /// Chain 196 deployments refuse a deployer who also holds an admin role.
    function assertRoles(
        address deployer,
        address guardian,
        address flagOwner,
        address pricingAdmin,
        address reviewerA,
        address reviewerB,
        address reviewerC
    ) public pure {
        require(
            guardian != address(0) && flagOwner != address(0) && pricingAdmin != address(0) && reviewerA != address(0)
                && reviewerB != address(0) && reviewerC != address(0),
            "Missing role"
        );
        require(
            guardian != deployer && flagOwner != deployer && pricingAdmin != deployer && reviewerA != deployer
                && reviewerB != deployer && reviewerC != deployer,
            "Role matches deployer"
        );
        require(
            guardian != flagOwner && guardian != pricingAdmin && flagOwner != pricingAdmin && reviewerA != reviewerB
                && reviewerA != reviewerC && reviewerB != reviewerC,
            "Roles must be distinct"
        );
    }
}
