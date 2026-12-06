// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IProcessor, TapeOut} from "./TapeOut.sol";

contract CertificateRegistry {
    struct Limits {
        uint16 capTx;
        uint16 capTxNew;
        uint16 capDay;
        uint16 capDayNew;
        uint16 holdAbove;
        uint8 hourStart;
        uint8 hourEnd;
    }

    struct Certificate {
        uint256 circuitId;
        bytes32 netlistHash;
        bytes32 vaultCodehash;
        bytes32 jsonHash;
        Limits limits;
    }

    /// secp256k1n / 2. Signatures with a larger s are malleable and rejected.
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;
    IProcessor public immutable processor;
    address public immutable prover;
    uint256 public immutable bounty;
    mapping(bytes32 => Certificate) private certificates;
    mapping(bytes32 => bool) public revoked;
    mapping(address => uint256) public rewards;

    event Registered(bytes32 indexed certId, uint256 indexed circuitId, bytes32 jsonHash);
    event Challenged(bytes32 indexed certId, address indexed challenger, uint256 inputs);
    event RewardPaid(address indexed challenger, uint256 amount);

    constructor(IProcessor processor_, address prover_, uint256 bounty_) {
        require(address(processor_).code.length != 0 && prover_ != address(0), "Invalid registry");
        processor = processor_;
        prover = prover_;
        bounty = bounty_;
    }

    function get(bytes32 certId) external view returns (Certificate memory) {
        return certificates[certId];
    }

    function certificateId(Certificate calldata cert) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), cert));
    }

    function register(Certificate calldata cert, bytes calldata sig) external payable returns (bytes32 certId) {
        certId = certificateId(cert);
        require(
            certificates[certId].jsonHash == bytes32(0) && cert.jsonHash != bytes32(0)
                && cert.vaultCodehash != bytes32(0) && msg.value == bounty,
            "Invalid certificate or bond"
        );

        if (msg.sender != prover) {
            require(sig.length == 65, "Prover signature required");
            bytes32 digest = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", certId));
            bytes32 r = bytes32(sig[:32]);
            bytes32 s = bytes32(sig[32:64]);
            uint8 v = uint8(sig[64]);
            require((v == 27 || v == 28) && uint256(s) <= HALF_N, "Invalid signature");
            require(ecrecover(digest, v, r, s) == prover, "Invalid signature");
        }

        Limits calldata limits = cert.limits;
        require(
            limits.capTx < type(uint16).max && limits.capTxNew < type(uint16).max && limits.capDay < type(uint16).max
                && limits.capDayNew < type(uint16).max && limits.holdAbove < type(uint16).max
                && limits.hourStart <= limits.hourEnd && limits.hourEnd <= 24,
            "Invalid policy limits"
        );
        (uint32 nIn, uint32 nOut, uint32 nState,) = processor.circuitInfo(cert.circuitId);
        require(
            nIn == 54 && nOut == 2 && nState == 0 && keccak256(processor.netlist(cert.circuitId)) == cert.netlistHash,
            "Invalid policy chip"
        );
        certificates[certId] = cert;
        emit Registered(certId, cert.circuitId, cert.jsonHash);
    }

    function isValid(bytes32 certId) public view returns (bool) {
        return certificates[certId].jsonHash != bytes32(0) && !revoked[certId];
    }

    function challenge(bytes32 certId, uint256 inputs) external {
        require(isValid(certId) && inputs < 1 << 54, "Invalid challenge");
        Certificate storage cert = certificates[certId];
        uint256 output = TapeOut.eval(processor, cert.circuitId, inputs, 7, 2);
        require(output & 1 != 0, "Chip refused or held");
        uint256 amount = uint16(inputs);
        uint256 spent = uint16(inputs >> 16);
        uint256 spentNew = uint16(inputs >> 32);
        uint256 hour = inputs >> 49;
        bool approved = inputs & (1 << 48) != 0;
        Limits storage limits = cert.limits;
        require(
            amount > limits.capTx || spent + amount > limits.capDay
                || (!approved && (spentNew + amount > limits.capDayNew || amount > limits.capTxNew))
                || hour < limits.hourStart || hour >= limits.hourEnd || output == 3
                || amount > limits.holdAbove,
            "No counterexample"
        );
        revoked[certId] = true;
        rewards[msg.sender] += bounty;
        emit Challenged(certId, msg.sender, inputs);
    }

    /// Pull the caller's own bounty. There is no recipient argument, so the bond cannot be redirected.
    function withdrawReward() external {
        uint256 amount = rewards[msg.sender];
        require(amount != 0, "Invalid reward withdrawal");
        rewards[msg.sender] = 0;
        emit RewardPaid(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "Reward transfer failed");
    }
}
