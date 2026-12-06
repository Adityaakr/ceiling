// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

contract FlagRegistry {
    struct Flag {
        uint64 timestamp;
        uint8 source;
        bytes32 evidence;
    }

    mapping(address => bool) public flaggers;
    mapping(address => Flag) public flags;

    event Flagged(address indexed who, uint8 indexed source, bytes32 evidence);

    constructor(address[] memory initialFlaggers) {
        for (uint256 i; i < initialFlaggers.length; ++i) {
            require(initialFlaggers[i] != address(0), "Invalid flagger");
            flaggers[initialFlaggers[i]] = true;
        }
    }

    function flaggedAt(address who) external view returns (uint64) {
        return flags[who].timestamp;
    }

    function flag(address who, uint8 source, bytes32 evidence) external {
        require(flaggers[msg.sender] && who != address(0) && source != 0 && evidence != bytes32(0), "Invalid flag");
        require(flags[who].timestamp == 0, "Already flagged");
        flags[who] = Flag(uint64(block.timestamp), source, evidence);
        emit Flagged(who, source, evidence);
    }
}
