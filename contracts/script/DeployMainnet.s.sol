// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {LocalScript} from "./Deploy.s.sol";
import {IProcessor} from "../src/TapeOut.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {CoverPool} from "../src/CoverPool.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
import {CoverDesk} from "../src/CoverDesk.sol";
import {ClaimsDesk} from "../src/ClaimsDesk.sol";
import {FlagRegistry} from "../src/FlagRegistry.sol";

// Mainnet deploy for the seven Ceiling contracts, plus the fork rehearsal.
// Create order matches Deploy.s.sol: CoverPool, VaultFactory (vault implementation
// inside the constructor), CertificateRegistry, CoverDesk, FlagRegistry, ClaimsDesk,
// then CoverPool.configure. Same deployer nonce therefore yields the same addresses.
//
// Reads chainId, token, processor, policyChip, pricingChip, and claimsChip from the
// JSON file scripts/deploy-mainnet.sh stages at CEILING_DEPLOYMENTS_FILE using
// deployments/chips.ts (parseTapeoutChips / tapeoutToDeployInput).

interface Cheat {
    function envOr(string calldata, bool) external view returns (bool);
    function envOr(string calldata, uint256) external view returns (uint256);
    function envOr(string calldata, address) external view returns (address);
    function envOr(string calldata, string calldata) external view returns (string memory);
    function envAddress(string calldata) external view returns (address);
    function readFile(string calldata) external view returns (string memory);
    function parseJsonAddress(string calldata, string calldata) external pure returns (address);
    function parseJsonUint(string calldata, string calldata) external pure returns (uint256);
    function projectRoot() external view returns (string memory);
    function toString(address) external pure returns (string memory);
    function toString(uint256) external pure returns (string memory);
    function toString(bytes32) external pure returns (string memory);
    function rpc(string calldata, string calldata) external returns (bytes memory);
    function startBroadcast() external;
    function startBroadcast(uint256) external;
    function startBroadcast(address) external;
    function stopBroadcast() external;
}

contract DeployMainnet is LocalScript {
    address internal constant USDT0 = 0x779Ded0c9e1022225f8E0630b35a9b54bE713736;
    Cheat internal constant cheat = Cheat(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Chips {
        IProcessor processor;
        uint256 policyChip;
        uint256 pricingChip;
        uint256 claimsChip;
    }

    struct Roles {
        address deployer;
        uint256 key;
        address owner;
        address treasury;
        address prover;
        address flagger;
        address flagger2;
        uint256 bounty;
    }

    struct Governance {
        address guardian;
        address flagOwner;
        address pricingAdmin;
        address reviewerA;
        address reviewerB;
        address reviewerC;
    }

    struct Result {
        address pool;
        address factory;
        address vaultImplementation;
        address registry;
        address cover;
        address flags;
        address claims;
        bytes32 vaultCodehash;
    }

    // Storage keeps the script under the stack limit. Forge runs it once per invocation.
    Roles private storedRoles;
    Governance private storedGov;
    Chips private storedChips;
    Result private storedResult;

    function run() external returns (string memory plan) {
        require(block.chainid == 196, "Wrong chain");
        bool rehearsal = cheat.envOr("CEILING_REHEARSAL", false);
        bool anvil = anvilAnswers();
        if (rehearsal) require(anvil, "Rehearsal requires an Anvil fork");
        else require(!anvil, "Refusing mainnet mode on an Anvil node");

        address token = cheat.envOr("CEILING_USDT0", USDT0);
        require(token == USDT0, "USDT0 address mismatch");
        require(USDT0.code.length != 0, "USDT0 has no code");

        storedRoles = loadRoles();
        storedGov = loadGovernance();
        storedChips = loadChips();
        guard();
        if (cheat.envOr("CEILING_POOL", address(0)) != address(0)) {
            validateExisting();
        } else {
            // Split so the compiler stays under its stack limit. Nonce order matches Deploy.s.sol.
            deployPoolFactoryRegistry();
            deployCoverAndFlags();
            deployClaimsAndConfigure();
        }
        plan = string.concat(renderChips(), renderRoles(), renderGovernance(), renderDeployed(), renderTail());
    }

    /// Chain 196 deployments refuse a deployer who also holds an admin or reviewer role,
    /// and require pairwise distinct admin roles and pairwise distinct reviewers.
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

    function guard() private view {
        refuseDuplicates();
        requireConfigured();
        checkShape(storedChips.processor, storedChips.policyChip, 54, 2);
        checkShape(storedChips.processor, storedChips.pricingChip, 22, 16);
        checkShape(storedChips.processor, storedChips.claimsChip, 44, 16);
    }

    function requireConfigured() private view {
        require(
            address(storedChips.processor) != address(0) && storedChips.policyChip != 0 && storedChips.pricingChip != 0
                && storedChips.claimsChip != 0,
            "Set processor and chip ids in deployments/xlayer-mainnet.json"
        );
        require(
            storedChips.policyChip != storedChips.pricingChip && storedChips.pricingChip != storedChips.claimsChip
                && storedChips.policyChip != storedChips.claimsChip,
            "Chip ids are not distinct"
        );
    }

    function loadRoles() private view returns (Roles memory roles) {
        (roles.deployer, roles.key) = actor("DEPLOYER");
        roles.owner = cheat.envAddress("CEILING_OWNER");
        roles.treasury = cheat.envAddress("CEILING_TREASURY");
        roles.prover = cheat.envAddress("CEILING_PROVER");
        roles.flagger = cheat.envAddress("CEILING_FLAGGER");
        roles.flagger2 = cheat.envAddress("CEILING_FLAGGER_2");
        roles.bounty = cheat.envOr("CEILING_CERT_BOND", uint256(0));
    }

    function loadGovernance() private view returns (Governance memory gov) {
        gov.guardian = cheat.envAddress("CEILING_GUARDIAN");
        gov.flagOwner = cheat.envAddress("CEILING_FLAG_OWNER");
        gov.pricingAdmin = cheat.envAddress("CEILING_PRICING_ADMIN");
        gov.reviewerA = cheat.envAddress("CEILING_REVIEWER_A");
        gov.reviewerB = cheat.envAddress("CEILING_REVIEWER_B");
        gov.reviewerC = cheat.envAddress("CEILING_REVIEWER_C");
    }

    function loadChips() private view returns (Chips memory chips) {
        string memory path = cheat.envOr(
            "CEILING_DEPLOYMENTS_FILE", string.concat(cheat.projectRoot(), "/out/ceiling-deploy-input.json")
        );
        string memory json = cheat.readFile(path);
        require(cheat.parseJsonUint(json, ".chainId") == 196, "Deployments file chain is not 196");
        require(cheat.parseJsonAddress(json, ".token") == USDT0, "Deployments file token is not USDT0");
        chips.processor = IProcessor(cheat.parseJsonAddress(json, ".processor"));
        chips.policyChip = cheat.parseJsonUint(json, ".policyChip");
        chips.pricingChip = cheat.parseJsonUint(json, ".pricingChip");
        chips.claimsChip = cheat.parseJsonUint(json, ".claimsChip");
        require(
            address(chips.processor) == address(0) || address(chips.processor).code.length != 0, "Processor has no code"
        );
    }

    function refuseDuplicates() private view {
        Roles memory roles = storedRoles;
        Governance memory gov = storedGov;
        address processor = address(storedChips.processor);
        require(
            roles.deployer != address(0) && roles.owner != address(0) && roles.treasury != address(0)
                && roles.prover != address(0) && roles.flagger != address(0) && roles.flagger2 != address(0),
            "Missing role"
        );
        assertRoles(
            roles.deployer,
            gov.guardian,
            gov.flagOwner,
            gov.pricingAdmin,
            gov.reviewerA,
            gov.reviewerB,
            gov.reviewerC
        );
        require(roles.deployer != roles.owner, "Deployer duplicates owner");
        require(roles.deployer != roles.treasury, "Deployer duplicates treasury");
        require(roles.deployer != roles.prover, "Deployer duplicates prover");
        require(roles.deployer != roles.flagger && roles.deployer != roles.flagger2, "Deployer duplicates flagger");
        require(roles.flagger != roles.flagger2, "Flaggers must be distinct");
        requireNotSystem(roles.deployer, processor);
        requireNotSystem(roles.owner, processor);
        requireNotSystem(roles.treasury, processor);
        requireNotSystem(roles.prover, processor);
        requireNotSystem(roles.flagger, processor);
        requireNotSystem(roles.flagger2, processor);
        requireNotSystem(gov.guardian, processor);
        requireNotSystem(gov.flagOwner, processor);
        requireNotSystem(gov.pricingAdmin, processor);
        requireNotSystem(gov.reviewerA, processor);
        requireNotSystem(gov.reviewerB, processor);
        requireNotSystem(gov.reviewerC, processor);
    }

    function requireNotSystem(address who, address processor) private pure {
        require(who != USDT0, "Role is the USDT0 token");
        if (processor != address(0)) require(who != processor, "Role is the processor");
    }

    function broadcastFromDeployer() private {
        if (storedRoles.key != 0) cheat.startBroadcast(storedRoles.key);
        else if (cheat.envOr("CEILING_USE_KEYSTORE", false)) cheat.startBroadcast();
        else cheat.startBroadcast(storedRoles.deployer);
    }

    function deployPoolFactoryRegistry() private {
        broadcastFromDeployer();
        CoverPool pool = new CoverPool(USDT0, storedGov.guardian);
        VaultFactory factory = new VaultFactory(pool);
        CertificateRegistry registry =
            new CertificateRegistry(storedChips.processor, storedRoles.prover, storedRoles.bounty);
        cheat.stopBroadcast();
        storedResult.pool = address(pool);
        storedResult.factory = address(factory);
        storedResult.vaultImplementation = address(factory.implementation());
        storedResult.registry = address(registry);
        storedResult.vaultCodehash = factory.vaultCodehash();
    }

    function deployCoverAndFlags() private {
        broadcastFromDeployer();
        CoverDesk cover = new CoverDesk(
            CertificateRegistry(storedResult.registry),
            VaultFactory(storedResult.factory),
            CoverPool(storedResult.pool),
            storedRoles.treasury,
            storedGov.pricingAdmin,
            storedChips.pricingChip
        );
        address[] memory flaggers = new address[](2);
        flaggers[0] = storedRoles.flagger;
        flaggers[1] = storedRoles.flagger2;
        FlagRegistry flags = new FlagRegistry(storedGov.flagOwner, flaggers);
        cheat.stopBroadcast();
        storedResult.cover = address(cover);
        storedResult.flags = address(flags);
    }

    function deployClaimsAndConfigure() private {
        broadcastFromDeployer();
        ClaimsDesk claims = new ClaimsDesk(
            CoverDesk(storedResult.cover),
            FlagRegistry(storedResult.flags),
            storedChips.claimsChip,
            storedGov.reviewerA,
            storedGov.reviewerB,
            storedGov.reviewerC
        );
        CoverPool(storedResult.pool).configure(storedResult.cover, address(claims));
        cheat.stopBroadcast();
        storedResult.claims = address(claims);
    }

    function validateExisting() private {
        CoverPool pool = CoverPool(cheat.envOr("CEILING_POOL", address(0)));
        CoverDesk cover = CoverDesk(pool.coverDesk());
        ClaimsDesk claims = ClaimsDesk(pool.claimsDesk());
        require(
            pool.token() == USDT0 && pool.guardian() == storedGov.guardian && address(cover) != address(0)
                && address(claims) != address(0),
            "Existing deployment configuration differs"
        );
        require(cover.pool() == pool && claims.cover() == cover, "Existing deployment configuration differs");
        require(
            cover.registry().processor() == storedChips.processor && cover.registry().prover() == storedRoles.prover
                && cover.registry().bounty() == storedRoles.bounty,
            "Existing deployment configuration differs"
        );
        require(
            cover.treasury() == storedRoles.treasury && cover.admin() == storedGov.pricingAdmin
                && cover.pricingChip() == storedChips.pricingChip && claims.claimsChip() == storedChips.claimsChip
                && claims.flags().owner() == storedGov.flagOwner && claims.flags().flaggers(storedRoles.flagger)
                && claims.flags().flaggers(storedRoles.flagger2) && claims.reviewerA() == storedGov.reviewerA
                && claims.reviewerB() == storedGov.reviewerB && claims.reviewerC() == storedGov.reviewerC,
            "Existing deployment configuration differs"
        );
        VaultFactory factory = cover.factory();
        storedResult.pool = address(pool);
        storedResult.factory = address(factory);
        storedResult.vaultImplementation = address(factory.implementation());
        storedResult.registry = address(cover.registry());
        storedResult.cover = address(cover);
        storedResult.flags = address(claims.flags());
        storedResult.claims = address(claims);
        storedResult.vaultCodehash = factory.vaultCodehash();
    }

    function renderChips() private view returns (string memory) {
        string memory first = string.concat(
            line("chainId", cheat.toString(block.chainid)),
            line("token", cheat.toString(USDT0)),
            line("processor", cheat.toString(address(storedChips.processor)))
        );
        return string.concat(
            first,
            line("policyChip", cheat.toString(storedChips.policyChip)),
            line("pricingChip", cheat.toString(storedChips.pricingChip)),
            line("claimsChip", cheat.toString(storedChips.claimsChip))
        );
    }

    function renderRoles() private view returns (string memory) {
        string memory first = string.concat(
            line("deployer", cheat.toString(storedRoles.deployer)),
            line("owner", cheat.toString(storedRoles.owner)),
            line("treasury", cheat.toString(storedRoles.treasury)),
            line("prover", cheat.toString(storedRoles.prover))
        );
        return string.concat(
            first,
            line("flagger", cheat.toString(storedRoles.flagger)),
            line("flagger2", cheat.toString(storedRoles.flagger2)),
            line("certBond", cheat.toString(storedRoles.bounty))
        );
    }

    function renderGovernance() private view returns (string memory) {
        string memory first = string.concat(
            line("guardian", cheat.toString(storedGov.guardian)),
            line("flagOwner", cheat.toString(storedGov.flagOwner)),
            line("pricingAdmin", cheat.toString(storedGov.pricingAdmin))
        );
        return string.concat(
            first,
            line("reviewerA", cheat.toString(storedGov.reviewerA)),
            line("reviewerB", cheat.toString(storedGov.reviewerB)),
            line("reviewerC", cheat.toString(storedGov.reviewerC))
        );
    }

    function renderDeployed() private view returns (string memory) {
        return string.concat(
            line("pool", cheat.toString(storedResult.pool)),
            line("factory", cheat.toString(storedResult.factory)),
            line("vaultImplementation", cheat.toString(storedResult.vaultImplementation)),
            line("registry", cheat.toString(storedResult.registry))
        );
    }

    function renderTail() private view returns (string memory) {
        return string.concat(
            line("cover", cheat.toString(storedResult.cover)),
            line("flags", cheat.toString(storedResult.flags)),
            line("claims", cheat.toString(storedResult.claims)),
            line("vaultCodehash", cheat.toString(storedResult.vaultCodehash))
        );
    }

    function line(string memory key, string memory value) private pure returns (string memory) {
        return string.concat(key, "=", value, "\n");
    }

    function anvilAnswers() private returns (bool) {
        try vm.rpc("anvil_nodeInfo", "[]") returns (bytes memory info) {
            return info.length != 0;
        } catch {
            return false;
        }
    }
}
