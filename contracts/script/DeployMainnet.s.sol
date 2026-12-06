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

// Mainnet deploy for the seven contracts, plus the fork rehearsal CE-04 and CE-07 run.
// Create order matches Deploy.s.sol: CoverPool, VaultFactory (vault clone inside the
// constructor), CertificateRegistry, CoverDesk, FlagRegistry, ClaimsDesk, then
// CoverPool.configure. Same deployer nonce therefore yields the same addresses.
//
// Built against main before CE-03. When that branch merges, revisit this file before
// any send: CoverPool's payout breaker and ClaimsDesk's claims-per-term cap may add
// constructor arguments or change configure(). The fork address check has to be run
// again after that, and a dry-run confirm hash from this bytecode must not be reused.
//
// CE-01's deployments schema was not on origin. This script reads chainId, token,
// processor, policyChip, pricingChip and claimsChip from the JSON file
// scripts/deploy-mainnet.sh stages at CEILING_DEPLOYMENTS_FILE (a copy of
// deployments/xlayer-mainnet.json). Foundry's default file permission is read-only
// on contracts/out, so the shell copies the file there.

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
        uint256 bounty;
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
        storedChips = loadChips();
        guard();
        if (cheat.envOr("CEILING_POOL", address(0)) != address(0)) {
            validateExisting();
        } else {
            // Split so the compiler stays under its stack limit. Nonce order matches Deploy.s.sol.
            deployPoolFactoryRegistry();
            deployCoverFlagsClaims();
        }
        plan = string.concat(renderChips(), renderRoles(), renderDeployed(), renderTail());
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
        roles.bounty = cheat.envOr("CEILING_CERT_BOND", uint256(0));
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

    // The deployer is a fresh key and is not a vault owner. Prover and flagger may be
    // the same key (runbook: "prover+flagger (or two keys)"), and the fork demo may use
    // that same address as the owner. The deployer itself matches none of them.
    function refuseDuplicates() private view {
        Roles memory roles = storedRoles;
        address processor = address(storedChips.processor);
        require(
            roles.deployer != address(0) && roles.owner != address(0) && roles.treasury != address(0)
                && roles.prover != address(0) && roles.flagger != address(0),
            "Missing role"
        );
        require(roles.deployer != roles.owner, "Deployer duplicates owner");
        require(roles.deployer != roles.treasury, "Deployer duplicates treasury");
        require(roles.deployer != roles.prover, "Deployer duplicates prover");
        require(roles.deployer != roles.flagger, "Deployer duplicates flagger");
        require(roles.deployer != USDT0 && roles.owner != USDT0 && roles.treasury != USDT0, "Role is the USDT0 token");
        require(roles.prover != USDT0 && roles.flagger != USDT0, "Role is the USDT0 token");
        if (processor != address(0)) {
            require(
                roles.deployer != processor && roles.owner != processor && roles.treasury != processor,
                "Role is the processor"
            );
            require(roles.prover != processor && roles.flagger != processor, "Role is the processor");
        }
    }

    function broadcastFromDeployer() private {
        if (storedRoles.key != 0) cheat.startBroadcast(storedRoles.key);
        else if (cheat.envOr("CEILING_USE_KEYSTORE", false)) cheat.startBroadcast();
        else cheat.startBroadcast(storedRoles.deployer);
    }

    function deployPoolFactoryRegistry() private {
        broadcastFromDeployer();
        CoverPool pool = new CoverPool(USDT0);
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

    function deployCoverFlagsClaims() private {
        broadcastFromDeployer();
        CoverPool pool = CoverPool(storedResult.pool);
        VaultFactory factory = VaultFactory(storedResult.factory);
        CertificateRegistry registry = CertificateRegistry(storedResult.registry);
        CoverDesk cover = new CoverDesk(registry, factory, pool, storedRoles.treasury, storedChips.pricingChip);
        address[] memory flaggers = new address[](1);
        flaggers[0] = storedRoles.flagger;
        FlagRegistry flags = new FlagRegistry(flaggers);
        ClaimsDesk claims = new ClaimsDesk(cover, flags, storedChips.claimsChip);
        pool.configure(address(cover), address(claims));
        cheat.stopBroadcast();
        storedResult.cover = address(cover);
        storedResult.flags = address(flags);
        storedResult.claims = address(claims);
    }

    function validateExisting() private {
        CoverPool pool = CoverPool(cheat.envOr("CEILING_POOL", address(0)));
        CoverDesk cover = CoverDesk(pool.coverDesk());
        ClaimsDesk claims = ClaimsDesk(pool.claimsDesk());
        require(
            pool.token() == USDT0 && address(cover) != address(0) && address(claims) != address(0),
            "Existing deployment configuration differs"
        );
        require(cover.pool() == pool && claims.cover() == cover, "Existing deployment configuration differs");
        require(
            cover.registry().processor() == storedChips.processor && cover.registry().prover() == storedRoles.prover
                && cover.registry().bounty() == storedRoles.bounty,
            "Existing deployment configuration differs"
        );
        require(
            cover.treasury() == storedRoles.treasury && cover.pricingChip() == storedChips.pricingChip
                && claims.claimsChip() == storedChips.claimsChip && claims.flags().flaggers(storedRoles.flagger),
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
        return string.concat(
            line("chainId", cheat.toString(block.chainid)),
            line("token", cheat.toString(USDT0)),
            line("processor", cheat.toString(address(storedChips.processor))),
            line("policyChip", cheat.toString(storedChips.policyChip)),
            line("pricingChip", cheat.toString(storedChips.pricingChip)),
            line("claimsChip", cheat.toString(storedChips.claimsChip))
        );
    }

    function renderRoles() private view returns (string memory) {
        return string.concat(
            line("deployer", cheat.toString(storedRoles.deployer)),
            line("owner", cheat.toString(storedRoles.owner)),
            line("treasury", cheat.toString(storedRoles.treasury)),
            line("prover", cheat.toString(storedRoles.prover)),
            line("flagger", cheat.toString(storedRoles.flagger)),
            line("certBond", cheat.toString(storedRoles.bounty))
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
