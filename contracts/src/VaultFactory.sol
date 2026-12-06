// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {CeilingVault} from "./CeilingVault.sol";
import {CoverPool} from "./CoverPool.sol";
import {IProcessor} from "./TapeOut.sol";

contract VaultFactory {
    CeilingVault public immutable implementation;
    bytes32 public immutable vaultCodehash;
    mapping(address => bool) public isVault;

    event VaultCreated(address indexed vault, address indexed owner, address indexed processor, uint256 circuitId);

    constructor(CoverPool pool) {
        CeilingVault impl = new CeilingVault(pool);
        implementation = impl;
        vaultCodehash = keccak256(_runtime(address(impl)));
    }

    function create(address owner, address agent, IProcessor processor, uint256 circuitId)
        external
        returns (CeilingVault vault)
    {
        bytes memory init = abi.encodePacked(hex"3d602d80600a3d3981f3", _runtime(address(implementation)));
        address clone;
        assembly ("memory-safe") {
            clone := create(0, add(init, 32), mload(init))
        }
        require(clone != address(0), "Vault creation failed");
        vault = CeilingVault(clone);
        vault.initialize(owner, agent, processor, circuitId);
        isVault[clone] = true;
        emit VaultCreated(clone, owner, address(processor), circuitId);
    }

    function _runtime(address impl) private pure returns (bytes memory) {
        return abi.encodePacked(hex"363d3d373d3d3d363d73", impl, hex"5af43d82803e903d91602b57fd5bf3");
    }
}
