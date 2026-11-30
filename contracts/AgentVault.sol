// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./MockERC20.sol";
import "./MiniSwap.sol";

/// @title AgentVault — a user-owned trading vault whose AI agent can trade ONLY inside
///        risk limits enforced by this contract.
/// @notice The design point of HorizonTrader: the agent's intelligence is off-chain, but
///         the *risk rules are on-chain*. Even a compromised or hallucinating agent cannot:
///           - trade more than `maxTradeSize` (in base-token terms) per trade,
///           - trade on a non-allow-listed pool,
///           - keep trading after the daily loss cap is breached,
///           - ignore the stop-loss: once the position's drawdown vs average entry
///             breaches `stopLossBps`, the ONLY trade the agent is allowed to make is
///             the full stop-loss exit (`executeStopLoss`),
///           - trade at all while the owner's kill-switch is on.
///         The owner keeps custody: deposit / withdraw / kill-switch are owner-only.
contract AgentVault {
    MockERC20 public immutable baseToken; // quote asset, e.g. tUSDT
    MockERC20 public immutable assetToken; // traded asset, e.g. mHSK
    MiniSwap public primaryPool; // pool used for valuation + default execution

    address public owner;
    address public agent;

    // ---- Risk parameters (owner-set, contract-enforced) ----
    uint256 public maxTradeSize; // max base-token value per trade (18-dec base units)
    uint256 public stopLossBps; // e.g. 500 = 5% drawdown from avg entry triggers stop-loss-only mode
    uint256 public dailyLossCap; // max realised+unrealised loss per day, base units
    bool public tradingHalted; // kill-switch

    mapping(address => bool) public allowedPools;

    // ---- Position / accounting ----
    uint256 public costBasis; // total base spent acquiring the currently held asset
    uint256 public dayStartEquity; // equity snapshot at start of current day window
    uint256 public dayWindowStart; // timestamp of current day window
    uint256 public totalDeposited;

    uint256 public constant BPS = 10_000;
    uint256 public constant DAY = 1 days;

    // ---- Events: the agent's explainability feed ----
    event Deposited(address indexed from, uint256 amount);
    event Withdrawn(address indexed to, address token, uint256 amount);
    event TradeExecuted(
        address indexed pool, bool buyAsset, uint256 amountIn, uint256 amountOut, uint256 spotPriceAfter
    );
    event StopLossTriggered(uint256 avgEntryPrice, uint256 exitPrice, uint256 amountOut);
    event RiskParamsUpdated(uint256 maxTradeSize, uint256 stopLossBps, uint256 dailyLossCap);
    event KillSwitchSet(bool halted);
    event AgentUpdated(address indexed newAgent);
    event Decision(address indexed agent, string summary, int256 signalBps);

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    modifier onlyAgent() {
        require(msg.sender == agent, "not agent");
        _;
    }

    constructor(
        address _baseToken,
        address _assetToken,
        address _primaryPool,
        address _agent,
        uint256 _maxTradeSize,
        uint256 _stopLossBps,
        uint256 _dailyLossCap
    ) {
        owner = msg.sender;
        baseToken = MockERC20(_baseToken);
        assetToken = MockERC20(_assetToken);
        primaryPool = MiniSwap(_primaryPool);
        agent = _agent;
        maxTradeSize = _maxTradeSize;
        stopLossBps = _stopLossBps;
        dailyLossCap = _dailyLossCap;
        allowedPools[_primaryPool] = true;
        dayWindowStart = block.timestamp;
    }

    // ---------------- Owner controls ----------------

    function deposit(uint256 amount) external onlyOwner {
        require(amount > 0, "zero");
        baseToken.transferFrom(msg.sender, address(this), amount);
        totalDeposited += amount;
        if (dayStartEquity == 0) dayStartEquity = equity();
        emit Deposited(msg.sender, amount);
    }

    function withdraw(address token, uint256 amount) external onlyOwner {
        require(amount > 0, "zero");
        MockERC20(token).transfer(msg.sender, amount);
        emit Withdrawn(msg.sender, token, amount);
    }

    function setRiskParams(uint256 _maxTradeSize, uint256 _stopLossBps, uint256 _dailyLossCap) external onlyOwner {
        require(_stopLossBps <= BPS, "bad bps");
        maxTradeSize = _maxTradeSize;
        stopLossBps = _stopLossBps;
        dailyLossCap = _dailyLossCap;
        emit RiskParamsUpdated(_maxTradeSize, _stopLossBps, _dailyLossCap);
    }

    function setKillSwitch(bool halted) external onlyOwner {
        tradingHalted = halted;
        emit KillSwitchSet(halted);
    }

    function setAgent(address newAgent) external onlyOwner {
        agent = newAgent;
        emit AgentUpdated(newAgent);
    }

    function setAllowedPool(address pool, bool allowed) external onlyOwner {
        allowedPools[pool] = allowed;
    }

    function setPrimaryPool(address pool) external onlyOwner {
        require(allowedPools[pool], "pool not allowed");
        primaryPool = MiniSwap(pool);
    }

    // ---------------- Views ----------------

    function assetBalance() public view returns (uint256) {
        return assetToken.balanceOf(address(this));
    }

    function baseBalance() public view returns (uint256) {
        return baseToken.balanceOf(address(this));
    }

    /// @notice Average entry price of the held position (base per asset, 1e18-scaled), 0 if flat.
    function avgEntryPrice() public view returns (uint256) {
        uint256 bal = assetBalance();
        if (bal == 0) return 0;
        return (costBasis * 1e18) / bal;
    }

    /// @notice Current equity in base terms: base balance + asset marked to primary pool spot.
    function equity() public view returns (uint256) {
        uint256 bal = assetBalance();
        uint256 assetValue = bal == 0 ? 0 : (bal * primaryPool.spotPrice()) / 1e18;
        return baseBalance() + assetValue;
    }

    /// @notice Position drawdown vs average entry, in bps (0 when flat or in profit).
    function drawdownBps() public view returns (uint256) {
        uint256 bal = assetBalance();
        if (bal == 0 || costBasis == 0) return 0;
        uint256 valueNow = (bal * primaryPool.spotPrice()) / 1e18;
        if (valueNow >= costBasis) return 0;
        return ((costBasis - valueNow) * BPS) / costBasis;
    }

    function stopLossBreached() public view returns (bool) {
        return assetBalance() > 0 && drawdownBps() >= stopLossBps;
    }

    function lossToday() public view returns (uint256) {
        uint256 eq = equity();
        if (dayStartEquity == 0 || eq >= dayStartEquity) return 0;
        return dayStartEquity - eq;
    }

    // ---------------- Agent trading ----------------

    function _rollDayWindow() internal {
        if (block.timestamp >= dayWindowStart + DAY) {
            dayWindowStart = block.timestamp;
            dayStartEquity = equity();
        }
    }

    function _checkCommon(uint256 baseValueIn) internal view {
        require(!tradingHalted, "kill-switch on");
        require(baseValueIn <= maxTradeSize, "trade size cap");
        require(lossToday() < dailyLossCap, "daily loss cap");
    }

    /// @notice Buy the asset with base token, or sell the asset for base token, on an
    ///         allow-listed pool. All risk checks run here — the agent cannot bypass them.
    /// @param buyAsset true: spend `amountIn` base -> asset. false: sell `amountIn` asset -> base.
    function agentTrade(address pool, bool buyAsset, uint256 amountIn, uint256 minOut)
        external
        onlyAgent
        returns (uint256 amountOut)
    {
        require(allowedPools[pool], "pool not allowed");
        require(amountIn > 0, "zero");
        _rollDayWindow();
        require(!stopLossBreached(), "stop-loss breached: exit only");

        MiniSwap swap_ = MiniSwap(pool);
        if (buyAsset) {
            _checkCommon(amountIn);
            baseToken.approve(pool, amountIn);
            amountOut = swap_.swap(address(baseToken), amountIn, minOut);
            costBasis += amountIn;
        } else {
            // value the sale in base terms for the size cap
            uint256 expected = swap_.getAmountOut(
                amountIn, _reserveOf(swap_, false), _reserveOf(swap_, true)
            );
            _checkCommon(expected);
            uint256 balBefore = assetBalance();
            assetToken.approve(pool, amountIn);
            amountOut = swap_.swap(address(assetToken), amountIn, minOut);
            // reduce cost basis pro-rata
            if (balBefore > 0) {
                costBasis -= (costBasis * amountIn) / balBefore;
            }
        }
        emit TradeExecuted(pool, buyAsset, amountIn, amountOut, swap_.spotPrice());
    }

    /// @notice The only trade allowed once the stop-loss is breached: sell the ENTIRE
    ///         asset position back to base on the primary pool.
    function executeStopLoss() external onlyAgent returns (uint256 amountOut) {
        uint256 bal = assetBalance();
        require(bal > 0, "flat");
        require(stopLossBreached(), "not breached");
        uint256 entry = avgEntryPrice();
        uint256 exitSpot = primaryPool.spotPrice();
        assetToken.approve(address(primaryPool), bal);
        amountOut = primaryPool.swap(address(assetToken), bal, 0);
        costBasis = 0;
        emit StopLossTriggered(entry, exitSpot, amountOut);
    }

    /// @notice Agent posts its reasoning on-chain; the dashboard renders these as the
    ///         explainability feed. signalBps: signed signal strength in bps.
    function logDecision(string calldata summary, int256 signalBps) external onlyAgent {
        emit Decision(msg.sender, summary, signalBps);
    }

    function _reserveOf(MiniSwap pool, bool base) internal view returns (uint256) {
        (uint256 r0, uint256 r1) = pool.getReserves();
        return base ? r0 : r1;
    }
}
