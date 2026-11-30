const { expect } = require("chai");
const { ethers } = require("hardhat");

const U = (n) => ethers.parseEther(n.toString()); // 18-dec helper

describe("HorizonTrader", function () {
  let owner, agent, stranger;
  let usdt, hsk, pool, pool2, vault;

  beforeEach(async function () {
    [owner, agent, stranger] = await ethers.getSigners();

    const Mock = await ethers.getContractFactory("MockERC20");
    usdt = await Mock.deploy("Test USDT", "tUSDT", U(1000000));
    hsk = await Mock.deploy("Mock HSK", "mHSK", U(1000000));

    const Swap = await ethers.getContractFactory("MiniSwap");
    pool = await Swap.deploy(await usdt.getAddress(), await hsk.getAddress());
    pool2 = await Swap.deploy(await usdt.getAddress(), await hsk.getAddress());

    // Seed pool at price 10 tUSDT per mHSK: 100,000 tUSDT / 10,000 mHSK
    for (const p of [pool, pool2]) {
      await usdt.mint(owner.address, U(100000));
      await hsk.mint(owner.address, U(10000));
      await usdt.approve(await p.getAddress(), U(100000));
      await hsk.approve(await p.getAddress(), U(10000));
      await p.addLiquidity(U(100000), U(10000));
    }

    const Vault = await ethers.getContractFactory("AgentVault");
    vault = await Vault.deploy(
      await usdt.getAddress(),
      await hsk.getAddress(),
      await pool.getAddress(),
      agent.address,
      U(1000), // max trade size: 1,000 tUSDT
      500, // stop-loss: 5%
      U(2000) // daily loss cap: 2,000 tUSDT
    );

    await usdt.mint(owner.address, U(10000));
    await usdt.approve(await vault.getAddress(), U(10000));
    await vault.deposit(U(10000));
  });

  it("MiniSwap quotes and swaps with the 0.3% fee", async function () {
    const out = await pool.getAmountOut(U(100), U(100000), U(10000));
    expect(out).to.be.closeTo(U(9.96), U(0.01)); // ~100/10 minus fee & impact
    expect(await pool.spotPrice()).to.equal(U(10));
  });

  it("agent can buy within limits and the position is tracked", async function () {
    await vault.connect(agent).agentTrade(await pool.getAddress(), true, U(500), 0);
    expect(await vault.assetBalance()).to.be.gt(0);
    expect(await vault.costBasis()).to.equal(U(500));
    expect(await vault.avgEntryPrice()).to.be.gt(U(9));
  });

  it("contract blocks a trade above the per-trade size cap", async function () {
    await expect(
      vault.connect(agent).agentTrade(await pool.getAddress(), true, U(1001), 0)
    ).to.be.revertedWith("trade size cap");
  });

  it("contract blocks non-agent callers and non-allow-listed pools", async function () {
    await expect(
      vault.connect(stranger).agentTrade(await pool.getAddress(), true, U(100), 0)
    ).to.be.revertedWith("not agent");
    await expect(
      vault.connect(agent).agentTrade(await pool2.getAddress(), true, U(100), 0)
    ).to.be.revertedWith("pool not allowed");
  });

  it("kill-switch halts all agent trading", async function () {
    await vault.setKillSwitch(true);
    await expect(
      vault.connect(agent).agentTrade(await pool.getAddress(), true, U(100), 0)
    ).to.be.revertedWith("kill-switch on");
  });

  it("stop-loss: after a crash, normal trades are blocked and executeStopLoss exits fully", async function () {
    await vault.connect(agent).agentTrade(await pool.getAddress(), true, U(1000), 0);
    const held = await vault.assetBalance();
    expect(held).to.be.gt(0);

    // Whale crashes the price on the primary pool by dumping mHSK.
    await hsk.mint(stranger.address, U(8000));
    await hsk.connect(stranger).approve(await pool.getAddress(), U(8000));
    await pool.connect(stranger).swap(await hsk.getAddress(), U(8000), 0);

    expect(await vault.stopLossBreached()).to.equal(true);
    await expect(
      vault.connect(agent).agentTrade(await pool.getAddress(), true, U(10), 0)
    ).to.be.revertedWith("stop-loss breached: exit only");

    await expect(vault.connect(agent).executeStopLoss())
      .to.emit(vault, "StopLossTriggered");
    expect(await vault.assetBalance()).to.equal(0);
    expect(await vault.costBasis()).to.equal(0);
  });

  it("owner can withdraw at any time; agent cannot", async function () {
    await expect(vault.connect(agent).withdraw(await usdt.getAddress(), U(1)))
      .to.be.revertedWith("not owner");
    const before = await usdt.balanceOf(owner.address);
    await vault.withdraw(await usdt.getAddress(), U(2500));
    expect(await usdt.balanceOf(owner.address)).to.equal(before + U(2500));
  });

  it("agent decisions are logged on-chain as events", async function () {
    await expect(vault.connect(agent).logDecision("Spread 182bps pool B vs A — buying", 182))
      .to.emit(vault, "Decision")
      .withArgs(agent.address, "Spread 182bps pool B vs A — buying", 182);
  });
});
