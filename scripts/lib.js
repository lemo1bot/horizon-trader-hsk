// Shared deployment helper: deploys the full HorizonTrader stack and seeds two pools.
// Used by scripts/deploy.js (testnet/localhost) and scripts/demo.js (in-process chain).
const { ethers } = require("hardhat");

const U = (n) => ethers.parseEther(n.toString());

async function deployStack({ deployer, agent, priceA = 10, priceB = 10.6, verbose = true }) {
  const log = (...a) => verbose && console.log(...a);

  const Mock = await ethers.getContractFactory("MockERC20", deployer);
  const usdt = await Mock.deploy("Test USDT", "tUSDT", U(1000000));
  const hsk = await Mock.deploy("Mock HSK", "mHSK", U(1000000));
  log("tUSDT:", await usdt.getAddress());
  log("mHSK :", await hsk.getAddress());

  const Swap = await ethers.getContractFactory("MiniSwap", deployer);
  const poolA = await Swap.deploy(await usdt.getAddress(), await hsk.getAddress());
  const poolB = await Swap.deploy(await usdt.getAddress(), await hsk.getAddress());
  log("PoolA:", await poolA.getAddress(), `(price ${priceA})`);
  log("PoolB:", await poolB.getAddress(), `(price ${priceB})`);

  // Seed each pool with 100,000 tUSDT and the mHSK amount implied by its price.
  for (const [pool, price] of [[poolA, priceA], [poolB, priceB]]) {
    const assetAmt = ethers.parseEther((100000 / price).toFixed(18));
    await usdt.mint(deployer.address, U(100000));
    await hsk.mint(deployer.address, assetAmt);
    await usdt.approve(await pool.getAddress(), U(100000));
    await hsk.approve(await pool.getAddress(), assetAmt);
    await pool.addLiquidity(U(100000), assetAmt);
  }

  const Vault = await ethers.getContractFactory("AgentVault", deployer);
  const vault = await Vault.deploy(
    await usdt.getAddress(),
    await hsk.getAddress(),
    await poolA.getAddress(),
    agent.address,
    U(1000), // max trade size 1,000 tUSDT
    500, // stop-loss 5%
    U(2000) // daily loss cap 2,000 tUSDT
  );
  log("Vault:", await vault.getAddress());
  await vault.setAllowedPool(await poolB.getAddress(), true);

  return { usdt, hsk, poolA, poolB, vault };
}

module.exports = { deployStack, U };
