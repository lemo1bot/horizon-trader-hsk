require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();

const HSK_TESTNET_RPC = process.env.HSK_TESTNET_RPC || "https://hashkeychain-testnet.alt.technology";
const accounts = process.env.DEPLOYER_PRIVATE_KEY ? [process.env.DEPLOYER_PRIVATE_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: { optimizer: { enabled: true, runs: 200 } },
  },
  networks: {
    hardhat: {},
    localhost: { url: "http://127.0.0.1:8545" },
    // HashKey Chain Testnet — chain ID 133 (docs.hskchain.net). Deploy script asserts
    // the connected chain ID before sending anything.
    hskTestnet: {
      url: HSK_TESTNET_RPC,
      chainId: 133,
      accounts,
    },
    // HashKey Chain Mainnet — chain ID 177. NOT used in this hackathon build phase:
    // mainnet deployment is a winner-claim step for the user (see SUBMISSION.md).
    hskMainnet: {
      url: process.env.HSK_MAINNET_RPC || "https://mainnet.hsk.xyz",
      chainId: 177,
      accounts,
    },
  },
};
