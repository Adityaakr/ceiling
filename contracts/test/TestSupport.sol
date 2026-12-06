// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor} from "../src/TapeOut.sol";
import {VaultFactory} from "../src/VaultFactory.sol";
import {CoverPool} from "../src/CoverPool.sol";
import {CertificateRegistry} from "../src/CertificateRegistry.sol";
import {CoverDesk} from "../src/CoverDesk.sol";
import {CeilingVault} from "../src/CeilingVault.sol";
import {ClaimsDesk} from "../src/ClaimsDesk.sol";
import {FlagRegistry} from "../src/FlagRegistry.sol";

interface Vm {
    function warp(uint256) external;
    function skip(bool) external;
    function prank(address) external;
    function expectRevert() external;
    function expectRevert(bytes calldata) external;
    function deal(address, uint256) external;
    function addr(uint256) external pure returns (address);
    function sign(uint256, bytes32) external pure returns (uint8, bytes32, bytes32);
    function readFile(string calldata) external view returns (string memory);
    function parseJsonBytes(string calldata, string calldata) external pure returns (bytes memory);
    function parseBytes(string calldata) external pure returns (bytes memory);
    function envOr(string calldata, string calldata) external view returns (string memory);
    function record() external;
    function accesses(address) external returns (bytes32[] memory, bytes32[] memory);
    function load(address, bytes32) external view returns (bytes32);
    function store(address, bytes32, bytes32) external;
}

interface Token {
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

abstract contract TestSupport {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant CENT = 10_000;
    address internal constant AGENT = address(0xa613);
    address internal constant PAYEE = address(0x5246);
    address internal constant TREASURY = address(0x6378);
    address internal constant GUARDIAN = address(0x6a11);
    address internal constant PRICING_ADMIN = address(0xA0D1);
    address internal constant FLAGGER_B = address(0xF1A6);
    address internal constant REVIEWER_A = address(0xA11);
    address internal constant REVIEWER_B = address(0xA12);
    address internal constant REVIEWER_C = address(0xA13);

    Token internal token;
    IProcessor internal processor;
    VaultFactory internal factory;
    CoverPool internal pool;
    CertificateRegistry internal registry;
    CoverDesk internal cover;
    FlagRegistry internal flags;
    ClaimsDesk internal claims;
    CeilingVault internal vault;
    bytes32 internal certificate;
    uint256 internal policyChip;

    function connect(address asset, IProcessor chipHost, uint256 policy, uint256 price, uint256 claim) internal {
        token = Token(asset);
        processor = chipHost;
        policyChip = policy;
        pool = new CoverPool(asset, GUARDIAN);
        factory = new VaultFactory(pool);
        registry = new CertificateRegistry(processor, address(this), 0);
        cover = new CoverDesk(registry, factory, pool, TREASURY, PRICING_ADMIN, price);
        address[] memory flaggers = new address[](2);
        flaggers[0] = address(this);
        flaggers[1] = FLAGGER_B;
        flags = new FlagRegistry(address(this), flaggers);
        claims = new ClaimsDesk(cover, flags, claim, REVIEWER_A, REVIEWER_B, REVIEWER_C);
        pool.configure(address(cover), address(claims));
        vault = factory.create(address(this), AGENT, processor, policy);
    }

    function register(uint16 capTx, uint16 capTxNew, uint16 capDay, uint16 capDayNew, uint16 holdAbove)
        internal
        returns (bytes32)
    {
        return registry.register(
            CertificateRegistry.Certificate({
                circuitId: policyChip,
                netlistHash: keccak256(processor.netlist(policyChip)),
                vaultCodehash: factory.vaultCodehash(),
                jsonHash: keccak256("test certificate"),
                limits: CertificateRegistry.Limits(capTx, capTxNew, capDay, capDayNew, holdAbove, 0, 24)
            }),
            ""
        );
    }

    function flagPayee(address who, bytes32 evidence) internal {
        flags.flag(who, 1, evidence);
        vm.prank(FLAGGER_B);
        flags.flag(who, 1, evidence);
    }

    function pay(address payee, uint256 cents) internal returns (uint256) {
        vm.prank(AGENT);
        return vault.pay(payee, cents * CENT, bytes32(0));
    }

    function fundAndBuy(uint32 limit) internal returns (uint256) {
        require(token.approve(address(pool), 200e6));
        pool.deposit(200e6);
        require(token.transfer(address(vault), 30e6));
        uint256 premium = cover.quote(certificate, limit) * CENT;
        require(token.approve(address(cover), premium));
        return cover.buy(vault, certificate, limit, premium);
    }
}
