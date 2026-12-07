// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CeilingVault} from "./CeilingVault.sol";
import {CoverPool} from "./CoverPool.sol";
import {IProcessor} from "./TapeOut.sol";

contract VaultFactory {
    CeilingVault public immutable implementation;
    bytes32 public immutable vaultCodehash;
    uint256 private nextNonce;
    mapping(address => bool) public isVault;

    event VaultCreated(address indexed vault, address indexed owner, address indexed processor, uint256 circuitId);

    constructor(CoverPool pool) {
        CeilingVault impl = new CeilingVault(pool);
        implementation = impl;
        vaultCodehash = keccak256(_runtime(address(impl)));
        // EIP-161 starts the nonce at 1, and deploying the implementation consumes it.
        nextNonce = 2;
    }

    function create(address owner, address agent, IProcessor processor, uint256 circuitId)
        external
        returns (CeilingVault vault)
    {
        uint256 nonce = nextNonce;
        address predicted = predict(address(this), nonce);
        nextNonce = nonce + 1;
        bytes memory init = abi.encodePacked(hex"3d602d80600a3d3981f3", _runtime(address(implementation)));
        isVault[predicted] = true;
        emit VaultCreated(predicted, owner, address(processor), circuitId);
        address clone;
        assembly ("memory-safe") {
            clone := create(0, add(init, 32), mload(init))
        }
        require(clone == predicted, "Vault creation failed");
        vault = CeilingVault(clone);
        vault.initialize(owner, agent, processor, circuitId);
    }

    /// Address of the contract `deployer` will create at `nonce`, per EIP-161 RLP rules.
    function predict(address deployer, uint256 nonce) public pure returns (address) {
        bytes memory data;
        if (nonce == 0) {
            data = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(0x80));
        } else if (nonce <= 0x7f) {
            // forge-lint: disable-next-line(unsafe-typecast)
            data = abi.encodePacked(bytes1(0xd6), bytes1(0x94), deployer, bytes1(uint8(nonce)));
        } else if (nonce <= 0xff) {
            // forge-lint: disable-next-line(unsafe-typecast)
            data = abi.encodePacked(bytes1(0xd7), bytes1(0x94), deployer, bytes1(0x81), uint8(nonce));
        } else if (nonce <= 0xffff) {
            // forge-lint: disable-next-line(unsafe-typecast)
            data = abi.encodePacked(bytes1(0xd8), bytes1(0x94), deployer, bytes1(0x82), uint16(nonce));
        } else if (nonce <= 0xffffff) {
            // forge-lint: disable-next-line(unsafe-typecast)
            data = abi.encodePacked(bytes1(0xd9), bytes1(0x94), deployer, bytes1(0x83), uint24(nonce));
        } else {
            require(nonce <= type(uint32).max, "Nonce too large");
            // forge-lint: disable-next-line(unsafe-typecast)
            data = abi.encodePacked(bytes1(0xda), bytes1(0x94), deployer, bytes1(0x84), uint32(nonce));
        }
        return address(uint160(uint256(keccak256(data))));
    }

    function _runtime(address impl) private pure returns (bytes memory) {
        return abi.encodePacked(hex"363d3d373d3d3d363d73", impl, hex"5af43d82803e903d91602b57fd5bf3");
    }
}
