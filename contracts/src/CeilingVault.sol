// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, Stablecoin, TapeOut, NonReentrant} from "./TapeOut.sol";
import {CoverPool} from "./CoverPool.sol";

contract CeilingVault is NonReentrant {
    enum Outcome {
        Refused,
        Paid,
        Held,
        Released
    }

    struct Record {
        address payee;
        uint64 timestamp;
        Outcome outcome;
        bool approved;
        uint256 amount;
        uint256 refunded;
        bytes32 memo;
    }

    uint256 internal constant DEDUCTIBLE = 100 * Stablecoin.CENT;
    address public immutable token;
    CoverPool public immutable pool;
    address public owner;
    address public agent;
    IProcessor public processor;
    uint256 public circuitId;
    uint256 public day;
    uint256 public spent;
    uint256 public spentNew;
    uint256 public paymentCount;
    mapping(address => bool) public allowed;
    mapping(uint256 => Record) public payments;
    mapping(uint256 => uint256) public reimbursement;
    mapping(uint256 => bool) public halvedReimbursement;

    event Payment(
        uint256 indexed payId,
        address indexed payee,
        uint256 amount,
        bool approved,
        Outcome outcome,
        uint256 inputs,
        uint256 indexed chip
    );
    event Refunded(uint256 indexed payId, uint256 amount);
    event Released(uint256 indexed payId);
    event Recovered(uint256 indexed payId, uint256 amount);
    event AgentUpdated(address agent);
    event Allowed(address indexed payee, bool on);
    event VaultWithdrawal(address indexed to, uint256 amount);
    event PayoutRecorded(uint256 indexed payId, uint256 amount);

    constructor(CoverPool pool_) {
        pool = pool_;
        token = pool_.token();
        owner = address(this);
    }

    function initialize(address owner_, address agent_, IProcessor processor_, uint256 circuitId_) external {
        require(
            owner == address(0) && owner_ != address(0) && agent_ != address(0)
                && address(processor_).code.length != 0,
            "Invalid vault"
        );
        owner = owner_;
        agent = agent_;
        processor = processor_;
        circuitId = circuitId_;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Owner required");
        _;
    }

    function setAllowed(address payee, bool on) external onlyOwner {
        allowed[payee] = on;
        emit Allowed(payee, on);
    }

    function setAgent(address key) external onlyOwner {
        require(key != address(0), "Invalid agent");
        agent = key;
        emit AgentUpdated(key);
    }

    function pay(address payee, uint256 amount, bytes32 memo) external nonReentrant returns (uint256 payId) {
        require(msg.sender == agent && payee != address(0) && payee != address(this), "Invalid payment");
        require(amount != 0 && amount % Stablecoin.CENT == 0, "Use whole cents");

        uint256 currentDay = block.timestamp / 1 days;
        if (day != currentDay) {
            day = currentDay;
            spent = 0;
            spentNew = 0;
        }
        bool approved = allowed[payee];
        uint256 cents = amount / Stablecoin.CENT;
        uint256 inputs = TapeOut.packPolicy(cents, spent, spentNew, approved, block.timestamp / 1 hours % 24);
        uint256 answer = TapeOut.eval(processor, circuitId, inputs, 7, 2);
        Outcome outcome = Outcome.Refused;
        if (answer == 1 && cents < type(uint16).max) {
            outcome = Outcome.Paid;
            spent += cents;
            if (!approved) spentNew += cents;
        } else if (answer == 2) {
            outcome = Outcome.Held;
        }
        payId = ++paymentCount;
        payments[payId] = Record(payee, uint64(block.timestamp), outcome, approved, amount, 0, memo);
        emit Payment(payId, payee, amount, approved, outcome, inputs, circuitId);
        if (outcome == Outcome.Paid) Stablecoin.send(token, payee, amount);
    }

    function payment(uint256 payId) external view returns (Record memory) {
        return payments[payId];
    }

    function release(uint256 payId) external nonReentrant onlyOwner {
        Record storage record = payments[payId];
        require(record.outcome == Outcome.Held, "Payment is not held");
        record.outcome = Outcome.Released;
        emit Released(payId);
        Stablecoin.send(token, record.payee, record.amount);
    }

    function withdraw(address to, uint256 amount) external nonReentrant onlyOwner {
        require(to != address(0), "Invalid recipient");
        emit VaultWithdrawal(to, amount);
        Stablecoin.send(token, to, amount);
    }

    function recordPayout(uint256 payId, uint256 amount, bool halved) external {
        require(msg.sender == pool.claimsDesk(), "Claims desk required");
        reimbursement[payId] = amount;
        halvedReimbursement[payId] = halved;
        emit PayoutRecorded(payId, amount);
    }

    function refund(uint256 payId, uint256 amount) external nonReentrant {
        Record storage record = payments[payId];
        require(
            msg.sender == record.payee && (record.outcome == Outcome.Paid || record.outcome == Outcome.Released),
            "Payee of completed payment required"
        );
        require(
            amount != 0 && amount % Stablecoin.CENT == 0 && amount <= record.amount - record.refunded, "Invalid refund"
        );
        record.refunded += amount;
        uint256 recovery = 0;
        uint256 paid = reimbursement[payId];
        if (paid != 0) {
            uint256 cents = (record.amount - record.refunded) / Stablecoin.CENT;
            uint256 base = halvedReimbursement[payId] ? cents >> 1 : cents;
            uint256 gross = base * Stablecoin.CENT;
            uint256 compensable = gross > DEDUCTIBLE ? gross - DEDUCTIBLE : 0;
            if (paid > compensable) {
                reimbursement[payId] = compensable;
                recovery = paid - compensable;
            }
        }
        emit Refunded(payId, amount);
        if (recovery != 0) emit Recovered(payId, recovery);
        Stablecoin.pull(token, msg.sender, address(this), amount);
        if (recovery != 0) Stablecoin.send(token, address(pool), recovery);
    }
}
