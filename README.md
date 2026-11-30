# HorizonTrader — AI Trading Agent with On-Chain Risk Controls

**HSK Chain Horizon Hackathon · Seoul — Track 1: AI Agent Trading**
Built solo during the hackathon (Nov–Dec 2026) by `hacker4269672` / `lemo1bot`.

> An AI agent that trades autonomously on HSK Chain — but the *risk rules live in the
> smart contract*, so the agent can never trade past the limits its owner set.

## The problem

AI trading agents are powerful and dangerous in equal measure: hand an LLM-driven
agent a wallet key and a bug, a hallucination or a prompt injection can drain it in
one transaction. Today's agents keep their risk rules in the same off-chain code that
makes the decisions — the guard and the driver are the same component.

## The solution

HorizonTrader splits the two:

- **The brain (off-chain agent)** watches two AMM pools on-chain, computes signals
  (cross-pool spread/arbitrage + EMA momentum), decides, and trades — explaining
  every decision by writing it on-chain as a `Decision` event.
- **The guard (on-chain `AgentVault`)** holds the user's funds and enforces, in
  Solidity, rules the agent *cannot* override:
  - per-trade size cap (base-token value, buys *and* sells),
  - allow-listed pools only,
  - daily loss cap,
  - **stop-loss circuit-breaker**: once the position's drawdown vs its average entry
    breaches the threshold, the vault rejects every normal trade — the *only* action
    left to the agent is `executeStopLoss()`, a full exit,
  - owner kill-switch, owner-only withdrawals, owner-rotatable agent address.

The owner keeps custody throughout. The agent is a *bounded* employee, not a keyholder
with unlimited discretion.

## How it maps to the Track 1 brief

| Brief requirement | Implementation |
|---|---|
| Monitor markets, analyze on-chain data | Agent polls pool reserves/spot prices directly from the AMM contracts |
| Identify signals, execute orders autonomously | Signal engine: spread detector + EMA momentum; agent signs and sends vault trades |
| Arbitrage / spread opportunities in real time | Cross-pool spread capture (buy cheap pool → sell rich pool, chunked to respect the cap) |
| Strict risk controls and stop-loss rules | Enforced **on-chain** in `AgentVault` (see above); tested |
| Conversational interface: positions & P&L in real time | Dashboard chat: "show my positions", "what's my P&L?", "why did you buy?" |
| Adjust position size, frequency, risk appetite, target assets | Chat commands + risk presets write owner parameters to the vault (bounded by the contract) |
| Trade on a DEX such as HSKSwap | Ships `MiniSwap`, a V2-style constant-product AMM on HSK testnet, because HSKSwap testnet deployment addresses are not publicly documented. The agent talks to pools through a single adapter surface (`getReserves`/`spotPrice`/`getAmountOut`/`swap`), so re-pointing at HSKSwap is an address change, not a rewrite. |

## Contracts

| Contract | Role |
|---|---|
| `contracts/MockERC20.sol` | Faucet-mintable test tokens (tUSDT, mHSK) for the demo economy |
| `contracts/MiniSwap.sol` | Minimal x·y=k AMM, 0.3% fee, one contract per pool |
| `contracts/AgentVault.sol` | The vault + on-chain risk engine + on-chain decision log |

## Quick start

```bash
npm install
npm test            # 8 tests: fee math, caps, allow-list, kill-switch, stop-loss, custody
npm run demo        # scripted end-to-end run on a local chain (see below)
```

### The scripted demo (`npm run demo`)

1. Two pools are seeded with a ~6% price dislocation (10.0 vs 10.6 tUSDT/mHSK).
2. The owner deposits 10,000 tUSDT into the vault.
3. The agent arbitrages the spread until the pools converge (**+33 tUSDT**).
4. A whale buys both pools → momentum rises → the agent opens a bounded position.
5. The whale dumps → price gaps down 72.9% through the stop-loss → the contract
   blocks normal trades → the agent executes the on-chain stop-loss exit.
6. Final equity **9,673 tUSDT** — the loss is the gap-crash on one bounded position;
   without the circuit-breaker the agent could have kept buying the falling knife.
   The run exports `frontend/demo-data.json`, which the dashboard replays.

### Dashboard

```bash
npx serve frontend   # or any static server
```

- **Replay mode** (default): equity curve, live decision feed and stats from the demo run.
- **Live mode**: connect MetaMask (HSK testnet, chainId **133**), enter the vault
  address, read live state, subscribe to on-chain `Decision` events, and — as the
  vault owner — set risk presets or flip the kill-switch with real transactions.
- **Chat**: ask about positions/P&L, ask *why* the agent traded, or instruct it:
  "set risk to conservative", "pause trading", "resume".

### Deploy to HSK testnet (chainId 133)

```bash
cp .env.example .env   # fill DEPLOYER_PRIVATE_KEY (throwaway wallet) — never commit .env
# fund the deployer with testnet HSK for gas via the HSK testnet faucet
npm run deploy:hsk-testnet   # asserts chainId 133 before sending anything
npm run agent -- --network hskTestnet   # standalone agent loop (after deploy)
```

Public testnet RPCs: `https://hashkeychain-testnet.alt.technology`,
`https://hashkey-testnet.drpc.org` (override with `HSK_TESTNET_RPC`).
Explorer: `https://hashkeychain-testnet-explorer.alt.technology`.

> **Mainnet note:** per the hackathon rules, winning teams deploy on HSK Chain
> **mainnet** (chainId 177) to claim a prize. The same deploy script supports it via
> `--network hskMainnet`; that step is intentionally left to the team post-results.

## Tech

Solidity 0.8.24 · Hardhat 2 · ethers v6 · dependency-light static frontend (ethers.js via CDN).
All trading value in the demo is test tokens with no monetary value.

## License

MIT
