// Scripted end-to-end demo on the in-process Hardhat network.
//
// Narrative arc (each step is a real on-chain action):
//   1. Two MiniSwap pools are seeded with a ~6% price dislocation (10.0 vs 10.6).
//   2. The owner deposits 10,000 tUSDT into the AgentVault.
//   3. The agent detects the spread and arbitrages it until the pools converge.
//   4. A whale starts buying on pool A -> momentum rises -> the agent opens a position.
//   5. The whale dumps -> price crashes through the 5% stop-loss -> the contract blocks
//      normal trades and the agent executes the on-chain stop-loss exit.
//   6. Final report: equity vs deposit, and the full on-chain decision log.
// Exports frontend/demo-data.json so the dashboard can replay this exact run.
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");
const { deployStack, U } = require("./lib");
const { HorizonAgent } = require("./agentCore");

const fmt = (x) => Number(ethers.formatEther(x)).toFixed(2);

async function main() {
  const [owner, agentSigner, whale] = await ethers.getSigners();
  console.log("Owner:", owner.address);
  console.log("Agent:", agentSigner.address);
  console.log("Whale:", whale.address);

  const { usdt, hsk, poolA, poolB, vault } = await deployStack({
    deployer: owner,
    agent: agentSigner,
    priceA: 10,
    priceB: 10.6,
  });

  // Owner funds the vault.
  await usdt.mint(owner.address, U(10000));
  await usdt.approve(await vault.getAddress(), U(10000));
  await vault.deposit(U(10000));
  console.log("\nDeposited 10,000 tUSDT into the vault.");

  const agent = new HorizonAgent({
    vault, poolA, poolB, usdt, hsk, agentSigner,
    config: { spreadThresholdBps: 100 },
  });
  await agent.snapshotEquity("start");

  console.log("\n--- Phase 1: spread arbitrage ---");
  for (let i = 1; i <= 4; i++) {
    const action = await agent.tick(`arb-${i}`);
    const { pa, pb } = await agent.prices();
    console.log(`  tick arb-${i}: ${action} | priceA ${fmt(pa)} priceB ${fmt(pb)} | equity ${fmt(await vault.equity())}`);
    if (action === "hold") break;
  }

  console.log("\n--- Phase 2: whale buys BOTH pools, momentum builds ---");
  await hsk.mint(whale.address, U(20000));
  await usdt.mint(whale.address, U(200000));
  await usdt.connect(whale).approve(await poolA.getAddress(), U(200000));
  await hsk.connect(whale).approve(await poolA.getAddress(), U(20000));
  await usdt.connect(whale).approve(await poolB.getAddress(), U(200000));
  await hsk.connect(whale).approve(await poolB.getAddress(), U(20000));
  for (let i = 1; i <= 3; i++) {
    // Buy on both pools in proportion to their base reserves so the *spread* stays
    // small while the *price level* rises — isolating the momentum signal.
    const [ra] = await poolA.getReserves();
    const [rb] = await poolB.getReserves();
    const buyB = (U(6000) * rb) / ra;
    await poolA.connect(whale).swap(await usdt.getAddress(), U(6000), 0);
    await poolB.connect(whale).swap(await usdt.getAddress(), buyB, 0);
    const action = await agent.tick(`mom-${i}`);
    console.log(`  whale buy ${i} done; agent: ${action} | equity ${fmt(await vault.equity())} | held ${fmt(await vault.assetBalance())} mHSK`);
  }

  console.log("\n--- Phase 3: whale dumps, stop-loss must fire ---");
  await poolA.connect(whale).swap(await hsk.getAddress(), U(9000), 0); // whale dumps mHSK
  console.log(`  priceA after dump: ${fmt(await poolA.spotPrice())} | drawdown: ${Number(await vault.drawdownBps()) / 100}%`);
  const action = await agent.tick("crash-1");
  console.log(`  agent action: ${action}`);

  const finalEquity = await vault.equity();
  const pnl = Number(ethers.formatEther(finalEquity)) - 10000;
  console.log("\n=== DEMO RESULT ===");
  console.log(`Final equity : ${fmt(finalEquity)} tUSDT`);
  console.log(`Net P&L      : ${pnl >= 0 ? "+" : ""}${pnl.toFixed(2)} tUSDT (deposit 10,000)`);
  console.log(`Asset held   : ${fmt(await vault.assetBalance())} mHSK`);
  console.log(`Decisions    : ${agent.decisions.length} logged on-chain`);

  const data = {
    generatedAt: new Date().toISOString(),
    network: "hardhat-local (scripted demo; same contracts deploy to HSK testnet, chainId 133)",
    contracts: {
      usdt: await usdt.getAddress(),
      hsk: await hsk.getAddress(),
      poolA: await poolA.getAddress(),
      poolB: await poolB.getAddress(),
      vault: await vault.getAddress(),
    },
    deposit: 10000,
    finalEquity: Number(ethers.formatEther(finalEquity)),
    pnl,
    equityCurve: agent.equityCurve,
    decisions: agent.decisions,
  };
  const out = path.join(__dirname, "..", "frontend", "demo-data.json");
  fs.writeFileSync(out, JSON.stringify(data, null, 2));
  console.log(`\nWrote ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
