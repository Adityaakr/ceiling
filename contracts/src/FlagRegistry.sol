// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// Listed flaggers confirm an address. A flag is visible to claims only after two confirmations.
/// The recorded time is the first confirmation, not the one that crossed the threshold.
/// The owner is expected to be a multisig; adding or removing a flagger waits out a timelock.
contract FlagRegistry {
    uint8 public constant SOURCE_GOPLUS = 1;
    uint8 public constant SOURCE_OKX = 2;
    uint8 public constant SOURCE_DESK = 3;
    struct Flag {
        uint64 firstAt;
        uint8 source;
        bytes32 evidence;
        uint8 confirmations;
    }

    struct Proposal {
        uint64 readyAt;
        bool add;
        bool active;
    }

    struct Confirmation {
        address flagger;
        uint64 at;
    }

    uint256 public constant CONFIRMATIONS = 2;
    uint256 public constant FLAGGER_TIMELOCK = 48 hours;
    uint256 public constant PROPOSAL_GRACE = 7 days;
    address public immutable owner;
    mapping(address => bool) public flaggers;
    mapping(address => Flag) public flags;
    mapping(address => mapping(address => bool)) public confirmed;
    mapping(address => Proposal) public flaggerProposals;
    mapping(address => Confirmation[]) private confirmationsOf;

    event Flagged(address indexed who, uint8 indexed source, bytes32 evidence);
    event FlaggerProposed(address indexed who, bool add, uint64 readyAt);
    event FlaggerUpdated(address indexed who, bool flaggers);
    event FlaggerCancelled(address indexed who);

    constructor(address owner_, address[] memory initialFlaggers) {
        require(owner_ != address(0) && initialFlaggers.length >= CONFIRMATIONS, "Invalid flagger");
        owner = owner_;
        for (uint256 i; i < initialFlaggers.length; ++i) {
            require(initialFlaggers[i] != address(0) && !flaggers[initialFlaggers[i]], "Invalid flagger");
            flaggers[initialFlaggers[i]] = true;
        }
    }

    function flaggedAt(address who) external view returns (uint64) {
        Confirmation[] storage list = confirmationsOf[who];
        uint256 live;
        uint64 first;
        for (uint256 i; i < list.length; ++i) {
            if (!flaggers[list[i].flagger]) continue;
            if (live == 0 || list[i].at < first) first = list[i].at;
            live++;
        }
        return live >= CONFIRMATIONS ? first : 0;
    }

    function flag(address who, uint8 source, bytes32 evidence) external {
        require(
            flaggers[msg.sender] && who != address(0) && source >= SOURCE_GOPLUS && source <= SOURCE_DESK
                && evidence != bytes32(0),
            "Invalid flag"
        );
        require(!confirmed[who][msg.sender], "Already flagged");
        confirmed[who][msg.sender] = true;
        confirmationsOf[who].push(Confirmation(msg.sender, uint64(block.timestamp)));
        Flag storage item = flags[who];
        if (item.firstAt == 0) {
            item.firstAt = uint64(block.timestamp);
            item.source = source;
            item.evidence = evidence;
        }
        item.confirmations += 1;
        emit Flagged(who, source, evidence);
    }

    function proposeFlagger(address who, bool add) external {
        require(msg.sender == owner && who != address(0) && flaggers[who] != add, "Invalid flagger proposal");
        flaggerProposals[who] = Proposal(uint64(block.timestamp + FLAGGER_TIMELOCK), add, true);
        emit FlaggerProposed(who, add, uint64(block.timestamp + FLAGGER_TIMELOCK));
    }

    function cancelFlagger(address who) external {
        require(msg.sender == owner && flaggerProposals[who].active, "No flagger proposal");
        delete flaggerProposals[who];
        emit FlaggerCancelled(who);
    }

    function executeFlagger(address who) external {
        Proposal memory item = flaggerProposals[who];
        require(
            item.active && block.timestamp >= item.readyAt && block.timestamp < item.readyAt + PROPOSAL_GRACE,
            "Flagger timelock"
        );
        delete flaggerProposals[who];
        flaggers[who] = item.add;
        emit FlaggerUpdated(who, item.add);
    }
}
