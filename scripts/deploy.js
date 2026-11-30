// Deploy the HorizonTrader stack to the selected network.
// Usage:
//   npx hardhat run scripts/deploy.js --network localhost
//   npx hardhat run scripts/deploy.js --network hskTestnet   (needs DEPLOYER_PRIVATE_KEY + testnet HSK for gas)
// Safety: on hskTestnet it asserts chain ID 133 before sending any transaction.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const { deployStack, U } = require("./lib");

async function main() {
  const [deployer] = await ethers.getSigners();
  const { chainId } = await ethers.provider.getNetwork();
  console.log(`Network: ${network.name} (chainId ${chainId})`);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`Balance : ${ethers.formatEther(await ethers.provider.getBalance(deployer.address))} (native)`);

  if (network.name === "hskTestnet" && chainId !== 133n) {
    throw new Error(`Refusing to deploy: expected HSK testnet chainId 133, got ${chainId}`);
  }

  // The agent is a separate signer when available (second account); on a single-key
  // network (testnet via .env) the deployer doubles as agent — acceptable for the demo
  // deployment, and the vault owner can rotate the agent address at any time.
  const signers = await ethers.getSigners();
  const agent = signers[1] || deployer;

  const { usdt, hsk, poolA, poolB, vault } = await deployStack({
    deployer,
    agent,
    priceA: 10,
    priceB: 10.6,
  });

  // Fund the vault with a starter deposit so the demo is alive immediately.
  await usdt.mint(deployer.address, U(10000));
  await usdt.approve(await vault.getAddress(), U(10000));
  await vault.deposit(U(10000));

  const out = {
    network: network.name,
    chainId: Number(chainId),
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    agent: agent.address,
    contracts: {
      usdt: await usdt.getAddress(),
      hsk: await hsk.getAddress(),
      poolA: await poolA.getAddress(),
      poolB: await poolB.getAddress(),
      vault: await vault.getAddress(),
    },
  };
  const file = path.join(__dirname, "..", `deployments.${network.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  console.log(`\nWrote ${file}`);
  console.log(JSON.stringify(out.contracts, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
