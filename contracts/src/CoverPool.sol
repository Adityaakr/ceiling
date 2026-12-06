// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IUSDT0, NonReentrant, Stablecoin} from "./TapeOut.sol";

contract CoverPool is NonReentrant {
    /// Payouts pause once today's claims reach this fraction of the assets held at the day's first payout.
    uint256 public constant DAILY_PAYOUT_DIVISOR = 7;
    address public immutable token;
    uint256 public constant PAUSE_DURATION = 7 days;
    address public immutable guardian;
    address private immutable deployer;
    uint256 public payoutsHaltedUntil;
    address public coverDesk;
    address public claimsDesk;
    uint256 public locked;
    uint256 public totalShares;
    uint256 public premiumsEarned;
    uint256 public claimsPaid;
    uint256 public payoutDay;
    uint256 public paidToday;
    uint256 public payoutBaseline;
    mapping(address => uint256) public sharesOf;

    event Deposited(address indexed provider, uint256 assets, uint256 shares);
    event Withdrawn(address indexed provider, uint256 assets, uint256 sharesOf);
    event Configured(address coverDesk, address claimsDesk);
    event CoverLocked(uint256 locked, uint256 assets);
    event CoverUnlocked(uint256 locked, uint256 assets);
    event PayoutWindow(uint256 payoutDay, uint256 paidToday, uint256 payoutBaseline);
    event ClaimPaid(address indexed vault, uint256 assets, uint256 locked, uint256 paidToday);
    event PayoutsHalted(address indexed guardian, uint256 until);

    constructor(address token_, address guardian_) {
        require(
            token_ != address(0) && token_.code.length != 0 && guardian_ != address(0) && guardian_ != msg.sender,
            "Missing token"
        );
        token = token_;
        guardian = guardian_;
        deployer = msg.sender;
    }

    function payoutsHalted() public view returns (bool) {
        return block.timestamp < payoutsHaltedUntil;
    }

    /// Pause claim payouts for seven days. The guardian can pause again, and cannot unpause early or move funds.
    function pausePayouts() external {
        require(msg.sender == guardian, "Guardian required");
        payoutsHaltedUntil = block.timestamp + PAUSE_DURATION;
        emit PayoutsHalted(msg.sender, payoutsHaltedUntil);
    }

    function configure(address cover, address claims) external {
        require(
            msg.sender == deployer && coverDesk == address(0) && cover != address(0) && claims != address(0)
                && cover.code.length != 0 && claims.code.length != 0,
            "Cannot configure pool"
        );
        coverDesk = cover;
        claimsDesk = claims;
        emit Configured(cover, claims);
    }

    /// Cap for the current UTC day. Before today's first payout this is today's assets divided by the daily share.
    function dailyPayoutCap() public view returns (uint256) {
        uint256 baseline = block.timestamp / 1 days == payoutDay ? payoutBaseline : totalAssets();
        return baseline / DAILY_PAYOUT_DIVISOR;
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
        totalShares += shares;
        sharesOf[msg.sender] += shares;
        emit Deposited(msg.sender, assets, shares);
        Stablecoin.pull(token, msg.sender, address(this), assets);
        require(totalAssets() == beforeAssets + assets, "Incorrect deposit");
    }

    function withdraw(uint256 shares) external nonReentrant returns (uint256 assets) {
        require(shares != 0 && shares <= sharesOf[msg.sender], "Invalid shares");
        assets = shares * (totalAssets() + 1) / (totalShares + 1e12);
        require(assets != 0 && assets <= freeAssets(), "Insufficient free assets");
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        emit Withdrawn(msg.sender, assets, shares);
        Stablecoin.send(token, msg.sender, assets);
    }

    function lock(uint256 assets, uint256 premium) external {
        require(msg.sender == coverDesk && assets <= freeAssets(), "Cannot reserve cover");
        locked += assets;
        premiumsEarned += premium;
        emit CoverLocked(locked, assets);
    }

    function unlock(uint256 assets) external {
        require(msg.sender == coverDesk, "Cover desk required");
        locked -= assets;
        emit CoverUnlocked(locked, assets);
    }

    function payClaim(address vault, uint256 assets) external nonReentrant {
        require(msg.sender == claimsDesk, "Claims desk required");
        require(!payoutsHalted(), "Payouts paused");
        require(vault != address(0) && assets != 0, "Invalid payout");
        uint256 today = block.timestamp / 1 days;
        if (payoutDay != today) {
            payoutDay = today;
            paidToday = 0;
            payoutBaseline = totalAssets();
            emit PayoutWindow(payoutDay, paidToday, payoutBaseline);
        }
        // A payout that starts under the daily share is paid in full, even when it crosses the share.
        // Later payouts that day revert. Deposits, withdrawals, and cover locks are not paused.
        require(paidToday < payoutBaseline / DAILY_PAYOUT_DIVISOR, "Payout breaker");
        paidToday += assets;
        locked -= assets;
        claimsPaid += assets;
        emit ClaimPaid(vault, assets, locked, paidToday);
        Stablecoin.send(token, vault, assets);
    }
}
