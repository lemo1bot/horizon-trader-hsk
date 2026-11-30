// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./MockERC20.sol";

/// @title MiniSwap — a minimal constant-product AMM (x * y = k, 0.3% fee).
/// @notice One contract = one pool. It intentionally exposes the same core surface a
///         Uniswap-V2-style pair/router exposes (reserves, getAmountOut, swap) so the
///         trading agent's exchange adapter can be re-pointed at HSKSwap on HSK Chain
///         by changing addresses, not logic. It exists because HSKSwap testnet
///         deployment addresses are not publicly documented (see README).
contract MiniSwap {
    MockERC20 public immutable token0; // quote / base, e.g. tUSDT
    MockERC20 public immutable token1; // asset, e.g. mHSK
    uint256 public reserve0;
    uint256 public reserve1;

    uint256 public constant FEE_BPS = 30; // 0.30%
    uint256 public constant BPS = 10_000;

    event LiquidityAdded(address indexed provider, uint256 amount0, uint256 amount1);
    event Swap(
        address indexed trader,
        address indexed tokenIn,
        uint256 amountIn,
        uint256 amountOut
    );

    constructor(address _token0, address _token1) {
        require(_token0 != _token1, "same token");
        token0 = MockERC20(_token0);
        token1 = MockERC20(_token1);
    }

    /// @notice Seed or top up the pool at the current ratio. Demo-grade: no LP shares,
    ///         liquidity is donated by the seeder (test tokens only).
    function addLiquidity(uint256 amount0, uint256 amount1) external {
        require(amount0 > 0 && amount1 > 0, "zero");
        token0.transferFrom(msg.sender, address(this), amount0);
        token1.transferFrom(msg.sender, address(this), amount1);
        reserve0 += amount0;
        reserve1 += amount1;
        emit LiquidityAdded(msg.sender, amount0, amount1);
    }

    function getReserves() external view returns (uint256, uint256) {
        return (reserve0, reserve1);
    }

    /// @notice Spot price of token1 denominated in token0, scaled by 1e18.
    function spotPrice() external view returns (uint256) {
        require(reserve1 > 0, "no liquidity");
        return (reserve0 * 1e18) / reserve1;
    }

    function getAmountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut)
        public
        pure
        returns (uint256)
    {
        require(amountIn > 0 && reserveIn > 0 && reserveOut > 0, "bad input");
        uint256 amountInWithFee = amountIn * (BPS - FEE_BPS);
        return (amountInWithFee * reserveOut) / (reserveIn * BPS + amountInWithFee);
    }

    /// @notice Swap an exact amount of one pool token for the other.
    /// @dev The trader must have approved this contract for `tokenIn`.
    function swap(address tokenIn, uint256 amountIn, uint256 minOut) external returns (uint256 amountOut) {
        require(amountIn > 0, "zero in");
        bool inIs0 = tokenIn == address(token0);
        require(inIs0 || tokenIn == address(token1), "token not in pool");

        (uint256 rIn, uint256 rOut) = inIs0 ? (reserve0, reserve1) : (reserve1, reserve0);
        amountOut = getAmountOut(amountIn, rIn, rOut);
        require(amountOut >= minOut, "slippage");
        require(amountOut < rOut, "pool drained");

        MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn);
        MockERC20(inIs0 ? address(token1) : address(token0)).transfer(msg.sender, amountOut);

        if (inIs0) {
            reserve0 += amountIn;
            reserve1 -= amountOut;
        } else {
            reserve1 += amountIn;
            reserve0 -= amountOut;
        }
        emit Swap(msg.sender, tokenIn, amountIn, amountOut);
    }
}
