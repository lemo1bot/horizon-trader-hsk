// Standalone agent runner for a deployed stack (localhost or HSK testnet).
// Usage: npx hardhat run scripts/agent.js --network <net>
// Reads deployments.<net>.json, then ticks every TICK_MS. On testnet there is no
// scripted whale, so the agent simply watches the two pools it seeded, arbitrages any
// spread that appears, manages momentum, and enforces the stop-loss — exactly the
// behaviour the demo script exercises locally.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { HorizonAgent } = require("./agentCore");

const TICK_MS = Number(process.env.TICK_MS || 15000);

async function main() {
  const file = path.join(__dirname, "..", `deployments.${network.name}.json`);
  if (!fs.existsSync(file)) throw new Error(`Missing ${file} — run scripts/deploy.js first`);
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));

  const signers = await ethers.getSigners();
  const agentSigner = signers.find((s) => s.address.toLowerCase() === dep.agent.toLowerCase()) || signers[0];

  const vault = await ethers.getContractAt("AgentVault", dep.contracts.vault);
  const poolA = await ethers.getContractAt("MiniSwap", dep.contracts.poolA);
  const poolB = await ethers.getContractAt("MiniSwap", dep.contracts.poolB);
  const usdt = await ethers.getContractAt("MockERC20", dep.contracts.usdt);
  const hsk = await ethers.getContractAt("MockERC20", dep.contracts.hsk);

  const agent = new HorizonAgent({ vault, poolA, poolB, usdt, hsk, agentSigner });
  console.log(`HorizonTrader agent live on ${network.name}. Vault ${dep.contracts.vault}. Tick ${TICK_MS}ms. Ctrl+C to stop.`);
  let i = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      const action = await agent.tick(`t${++i}`);
      console.log(`tick ${i}: ${action} | equity ${ethers.formatEther(await vault.equity())} tUSDT`);
    } catch (e) {
      console.error(`tick ${i} failed:`, e.shortMessage || e.message);
    }
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
