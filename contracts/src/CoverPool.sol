// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IUSDT0, NonReentrant, Stablecoin} from "./TapeOut.sol";

contract CoverPool is NonReentrant {
    address public immutable token;
    address private immutable deployer;
    address public coverDesk;
    address public claimsDesk;
    uint256 public locked;
    uint256 public totalShares;
    uint256 public premiumsEarned;
    uint256 public claimsPaid;
    mapping(address => uint256) public sharesOf;

    event Deposited(address indexed provider, uint256 assets, uint256 shares);
    event Withdrawn(address indexed provider, uint256 assets, uint256 shares);

    constructor(address token_) {
        require(token_.code.length != 0, "Missing token");
        token = token_;
        deployer = msg.sender;
    }

    function configure(address cover, address claims) external {
        require(
            msg.sender == deployer && coverDesk == address(0) && cover.code.length != 0 && claims.code.length != 0,
            "Cannot configure pool"
        );
        coverDesk = cover;
        claimsDesk = claims;
    }

    function totalAssets() public view returns (uint256) {
        return IUSDT0(token).balanceOf(address(this));
    }

    function freeAssets() public view returns (uint256) {
        return totalAssets() - locked;
    }

    function deposit(uint256 assets) external nonReentrant returns (uint256 shares) {
        uint256 beforeAssets = totalAssets();
        // Virtual assets and shares give the first depositor the same exchange rate as later LPs.
        shares = assets * (totalShares + 1e12) / (beforeAssets + 1);
        require(shares != 0, "Zero shares");
        Stablecoin.pull(token, msg.sender, address(this), assets);
        require(totalAssets() == beforeAssets + assets, "Incorrect deposit");
        totalShares += shares;
        sharesOf[msg.sender] += shares;
        emit Deposited(msg.sender, assets, shares);
    }

    function withdraw(uint256 shares) external nonReentrant returns (uint256 assets) {
        require(shares != 0 && shares <= sharesOf[msg.sender], "Invalid shares");
        assets = shares * (totalAssets() + 1) / (totalShares + 1e12);
        require(assets != 0 && assets <= freeAssets(), "Insufficient free assets");
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        Stablecoin.send(token, msg.sender, assets);
        emit Withdrawn(msg.sender, assets, shares);
    }

    function lock(uint256 assets, uint256 premium) external {
        require(msg.sender == coverDesk && assets <= freeAssets(), "Cannot reserve cover");
        locked += assets;
        premiumsEarned += premium;
    }

    function unlock(uint256 assets) external {
        require(msg.sender == coverDesk, "Cover desk required");
        locked -= assets;
    }

    function payClaim(address vault, uint256 assets) external nonReentrant {
        require(msg.sender == claimsDesk, "Claims desk required");
        locked -= assets;
        claimsPaid += assets;
        Stablecoin.send(token, vault, assets);
    }
}
