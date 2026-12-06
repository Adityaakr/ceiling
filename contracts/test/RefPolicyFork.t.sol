// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CeilingVault} from "../src/CeilingVault.sol";
import {IProcessor} from "../src/TapeOut.sol";
import {TestSupport, Token} from "./TestSupport.sol";

interface RefProcessor is IProcessor {
    function transistors() external view returns (address);
    function TAPEOUT_FEE() external view returns (uint256);
    function nextId() external view returns (uint256);
    function tapeout(bytes calldata netlist, uint32 nIn, uint32 nOut) external payable returns (uint256);
}

interface Transistors {
    function protocolFee() external view returns (uint256);
    function mintPrice() external view returns (uint256);
    function mint(uint256 id, uint256 amount) external payable;
}

interface Factory {
    function deployFee() external view returns (uint256);
    function isCPU(address) external view returns (bool);
    function createCPU(string calldata, string calldata, string calldata, uint256, uint256)
        external
        payable
        returns (address circuits, address transistors);
}

interface MoreVm {
    function ffi(string[] calldata) external returns (bytes memory);
    function parseJsonBytes(string calldata, string calldata) external pure returns (bytes memory);
    function projectRoot() external view returns (string memory);
    function toString(address) external pure returns (string memory);
    function toString(uint256) external pure returns (string memory);
    function writeFile(string calldata, string calldata) external;
    function lastFrameGas()
        external
        view
        returns (uint256 gasLimit, uint256 gasTotalUsed, uint256 gasMemoryUsed, int256 gasRefunded, uint256 gasRemaining, int256 gasStateUsed);
}

contract RefPolicyForkTest is TestSupport {
    MoreVm private constant more = MoreVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    Token private constant USDT0 = Token(0x779Ded0c9e1022225f8E0630b35a9b54bE713736);
    Token private constant BEM = Token(0x60e62Efa9405d6873C5deaBD4E6CC91c25363952);
    Factory private constant FACTORY = Factory(0x1f09DAeFA827f02CBb40967cc91b259763760761);

    event PayGas(string kind, uint256 gasUsed);

    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC1155Received.selector;
    }

    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return this.onERC721Received.selector;
    }

    function testForkRefPolicyPayAndChallenge() external {
        vm.skip(block.chainid != 196);
        fundForkBalance(BEM, address(this), 1e18);
        fundForkBalance(USDT0, address(this), 30e6);
        vm.deal(address(this), 1 ether);
        uint256 fee = FACTORY.deployFee();
        require(BEM.approve(address(FACTORY), fee));
        (address createdA, address createdB) = FACTORY.createCPU("Ceiling REF", "CLNG", "Ceiling agent cover", 10000, 0);
        address circuits = FACTORY.isCPU(createdA) ? createdA : createdB;
        require(
            FACTORY.isCPU(circuits),
            string.concat("Processor was not registered ", more.toString(createdA), " ", more.toString(createdB))
        );
        RefProcessor cpu = RefProcessor(circuits);
        // Cell netlists do not contain circuit ids. Tape them, then compile the REF policy against the ids returned.
        string memory cells = string(more.ffi(exportCommand(circuits, 1, 2, 3)));
        mintPure(cpu, cells);
        uint256 adderId = publishKey(cpu, cells, ".adder16", 32, 17);
        uint256 le16Id = publishKey(cpu, cells, ".le16", 32, 1);
        uint256 le5Id = publishKey(cpu, cells, ".le5", 10, 1);
        uint256 flatId = publishKey(cpu, cells, ".flat", 54, 2);
        string memory compiled = string(more.ffi(exportCommand(circuits, adderId, le16Id, le5Id)));
        mintRef(cpu, compiled);
        uint256 policyId = publishKey(cpu, compiled, ".policy", 54, 2);
        uint256 badId = publishKey(cpu, compiled, ".bad", 54, 2);

        connect(address(USDT0), cpu, policyId, 0, 0);
        certificate = register(1500, 500, 2000, 500, 1000);
        require(token.transfer(address(vault), 20e6));
        uint256 refGas = payGas(vault, 500);
        uint256 refused = pay(PAYEE, 600);
        assert(vault.payment(refused).outcome == CeilingVault.Outcome.Refused);
        assert(vault.payment(1).outcome == CeilingVault.Outcome.Paid);

        CeilingVault flatVault = factory.create(address(this), AGENT, cpu, flatId);
        require(token.transfer(address(flatVault), 10e6));
        uint256 flatGas = payGas(flatVault, 500);
        assert(flatVault.payment(1).outcome == CeilingVault.Outcome.Paid);
        emit PayGas("ref", refGas);
        emit PayGas("flat", flatGas);

        policyChip = badId;
        bytes32 badCertificate = register(1500, 500, 2000, 500, 1000);
        uint256 attack = 2000 | (uint256(12) << 49);
        registry.challenge(badCertificate, attack);
        assert(!registry.isValid(badCertificate));
        assert(registry.isValid(certificate));
        more.writeFile(
            "out/ref-gas.txt",
            string.concat("ref ", more.toString(refGas), "\nflat ", more.toString(flatGas), "\n")
        );
    }

    function exportCommand(address cpu, uint256 adderId, uint256 le16Id, uint256 le5Id)
        private
        view
        returns (string[] memory command)
    {
        command = new string[](6);
        command[0] = string.concat(more.projectRoot(), "/../node_modules/.bin/tsx");
        command[1] = string.concat(more.projectRoot(), "/../chips/export-ref.ts");
        command[2] = more.toString(cpu);
        command[3] = more.toString(adderId);
        command[4] = more.toString(le16Id);
        command[5] = more.toString(le5Id);
    }

    function mintPure(RefProcessor cpu, string memory compiled) private {
        uint256 gates = more.parseJsonBytes(compiled, ".adder16").length / 7;
        gates += more.parseJsonBytes(compiled, ".le16").length / 7;
        gates += more.parseJsonBytes(compiled, ".le5").length / 7;
        gates += more.parseJsonBytes(compiled, ".flat").length / 7;
        mint(cpu, gates);
    }

    function mintRef(RefProcessor cpu, string memory compiled) private {
        mint(cpu, nandCount(more.parseJsonBytes(compiled, ".policy")) + nandCount(more.parseJsonBytes(compiled, ".bad")));
    }

    bool private transistorsApproved;

    function mint(RefProcessor cpu, uint256 gates) private {
        Transistors transistors = Transistors(cpu.transistors());
        if (!transistorsApproved) {
            require(BEM.approve(address(transistors), type(uint256).max));
            transistorsApproved = true;
        }
        transistors.mint(0, gates);
    }

    function publishKey(RefProcessor cpu, string memory compiled, string memory key, uint32 inputs, uint32 outputs)
        private
        returns (uint256)
    {
        return publish(cpu, more.parseJsonBytes(compiled, key), inputs, outputs);
    }

    function publish(RefProcessor cpu, bytes memory netlist, uint32 inputs, uint32 outputs) private returns (uint256 id) {
        id = cpu.tapeout{value: cpu.TAPEOUT_FEE()}(netlist, inputs, outputs);
        assert(keccak256(cpu.netlist(id)) == keccak256(netlist));
    }

    function nandCount(bytes memory netlist) private pure returns (uint256 count) {
        uint256 offset;
        while (offset < netlist.length) {
            uint8 op = uint8(netlist[offset]);
            if (op == 0) {
                count += 1;
                offset += 7;
            } else if (op == 2) {
                require(offset + 31 <= netlist.length, "Truncated REF record");
                uint256 nIns = uint8(netlist[offset + 29]);
                offset += 31 + 3 * nIns;
            } else {
                revert("Unexpected netlist opcode");
            }
        }
    }

    function payGas(CeilingVault target, uint256 cents) private returns (uint256 used) {
        vm.prank(AGENT);
        target.pay(PAYEE, cents * CENT, bytes32(0));
        (, used,,,,) = more.lastFrameGas();
    }

    function fundForkBalance(Token asset, address account, uint256 amount) private {
        vm.record();
        asset.balanceOf(account);
        (bytes32[] memory reads,) = vm.accesses(address(asset));
        for (uint256 i; i < reads.length; ++i) {
            bytes32 previous = vm.load(address(asset), reads[i]);
            if (uint256(previous) != asset.balanceOf(account)) continue;
            vm.store(address(asset), reads[i], bytes32(amount));
            if (asset.balanceOf(account) == amount) return;
            vm.store(address(asset), reads[i], previous);
        }
        revert("Unable to locate the fork balance slot");
    }
}
