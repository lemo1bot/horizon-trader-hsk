// HorizonTrader agent core — the off-chain "brain".
//
// Strategy (deliberately simple, explainable, and bounded by the on-chain risk rules):
//   1. STOP-LOSS FIRST: if the vault reports the stop-loss is breached, exit fully.
//      The contract enforces this too — after a breach, exit is the only trade allowed.
//   2. SPREAD / ARBITRAGE: if the two pools disagree on price by more than
//      `spreadThresholdBps`, buy the asset on the cheap pool and sell it on the
//      expensive pool, capturing the spread (minus 2x 0.3% AMM fees).
//   3. MOMENTUM: if the primary pool's EMA is rising and the vault is flat, open a
//      bounded position; if the EMA turns down while holding, trim back to base.
// Every action (and notable skip) is written on-chain via vault.logDecision so the
// dashboard can render the agent's reasoning as a live, auditable feed.
const { ethers } = require("hardhat");

const fmt = (x) => Number(ethers.formatEther(x)).toFixed(2);

class HorizonAgent {
  constructor({ vault, poolA, poolB, usdt, hsk, agentSigner, config = {} }) {
    this.vault = vault;
    this.poolA = poolA;
    this.poolB = poolB;
    this.usdt = usdt;
    this.hsk = hsk;
    this.signer = agentSigner;
    this.cfg = Object.assign(
      {
        spreadThresholdBps: 100, // 1%
        tradeSize: ethers.parseEther("500"), // per arb leg / momentum entry (cap is on-chain)
        momentumFast: 3,
        momentumSlow: 5,
      },
      config
    );
    this.priceHistory = [];
    this.decisions = [];
    this.equityCurve = [];
  }

  async prices() {
    const [pa, pb] = await Promise.all([this.poolA.spotPrice(), this.poolB.spotPrice()]);
    return { pa, pb };
  }

  ema(values, n) {
    if (values.length === 0) return 0;
    const k = 2 / (n + 1);
    let e = values[0];
    for (const v of values) e = v * k + e * (1 - k);
    return e;
  }

  async log(summary, signalBps) {
    const tx = await this.vault.connect(this.signer).logDecision(summary, signalBps);
    await tx.wait();
    const entry = { summary, signalBps: Number(signalBps), time: new Date().toISOString() };
    this.decisions.push(entry);
    console.log(`  [agent] ${summary}`);
    return entry;
  }

  async snapshotEquity(label) {
    const eq = await this.vault.equity();
    this.equityCurve.push({ label, equity: Number(ethers.formatEther(eq)) });
    return eq;
  }

  /// One decision tick. Returns a short action string.
  async tick(tickLabel) {
    const vault = this.vault.connect(this.signer);
    const { pa, pb } = await this.prices();
    const priceA = Number(ethers.formatEther(pa));
    this.priceHistory.push(priceA);

    // 1) Stop-loss has absolute priority.
    if (await this.vault.stopLossBreached()) {
      const dd = await this.vault.drawdownBps();
      await this.log(`STOP-LOSS breached (drawdown ${Number(dd) / 100}%) — exiting full position`, -Number(dd));
      const tx = await vault.executeStopLoss();
      await tx.wait();
      await this.snapshotEquity(`${tickLabel}: after stop-loss`);
      return "stop-loss";
    }

    // 2) Spread / arbitrage between the two pools.
    const cheap = pa <= pb ? { pool: this.poolA, price: pa, name: "A" } : { pool: this.poolB, price: pb, name: "B" };
    const rich = pa <= pb ? { pool: this.poolB, price: pb, name: "B" } : { pool: this.poolA, price: pa, name: "A" };
    const spreadBps = Number(((rich.price - cheap.price) * 10000n) / cheap.price);
    if (spreadBps > this.cfg.spreadThresholdBps) {
      const size = this.cfg.tradeSize;
      await this.log(
        `Spread ${spreadBps}bps: pool ${rich.name} richer than pool ${cheap.name} — buy ${fmt(size)} tUSDT on ${cheap.name}, sell on ${rich.name}`,
        spreadBps
      );
      const balBeforeBuy = await this.vault.assetBalance();
      let tx = await vault.agentTrade(await cheap.pool.getAddress(), true, size, 0);
      await tx.wait();
      // Sell only the lot this arbitrage just acquired (never the momentum position),
      // in chunks: after a big price move the lot can be worth more than the vault's
      // per-trade cap (enforced on the base value of sells too), so split it.
      const cap = await this.vault.maxTradeSize();
      let lot = (await this.vault.assetBalance()) - balBeforeBuy;
      while (lot > 0n) {
        const [rBase, rAsset] = await rich.pool.getReserves();
        const expected = await rich.pool.getAmountOut(lot, rAsset, rBase);
        let chunk = lot;
        if (expected > cap) {
          chunk = (lot * cap * 95n) / (expected * 100n);
          if (chunk === 0n) chunk = lot; // dust guard
        }
        tx = await vault.agentTrade(await rich.pool.getAddress(), false, chunk, 0);
        await tx.wait();
        lot -= chunk;
      }
      await this.snapshotEquity(`${tickLabel}: after arb`);
      return "arbitrage";
    }

    // 3) Momentum on the primary pool.
    const fast = this.ema(this.priceHistory, this.cfg.momentumFast);
    const slow = this.ema(this.priceHistory, this.cfg.momentumSlow);
    const held = await this.vault.assetBalance();
    if (this.priceHistory.length >= this.cfg.momentumSlow && fast > slow && held === 0n) {
      const momBps = Math.round(((fast - slow) / slow) * 10000);
      await this.log(`Momentum up (EMA fast ${fast.toFixed(2)} > slow ${slow.toFixed(2)}) — opening bounded position`, momBps);
      const tx = await vault.agentTrade(await this.poolA.getAddress(), true, this.cfg.tradeSize, 0);
      await tx.wait();
      await this.snapshotEquity(`${tickLabel}: after momentum buy`);
      return "momentum-buy";
    }
    if (this.priceHistory.length >= this.cfg.momentumSlow && fast < slow && held > 0n) {
      const momBps = Math.round(((fast - slow) / slow) * 10000);
      await this.log(`Momentum down (EMA fast ${fast.toFixed(2)} < slow ${slow.toFixed(2)}) — trimming position to base`, momBps);
      const tx = await vault.agentTrade(await this.poolA.getAddress(), false, held, 0);
      await tx.wait();
      await this.snapshotEquity(`${tickLabel}: after momentum trim`);
      return "momentum-trim";
    }

    await this.snapshotEquity(`${tickLabel}: hold`);
    return "hold";
  }
}

module.exports = { HorizonAgent };
