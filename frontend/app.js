// HorizonTrader dashboard logic.
// Replay mode: replays frontend/demo-data.json (produced by scripts/demo.js).
// Live mode: connects MetaMask, reads an AgentVault on HSK testnet / local chain,
//            and (for the vault owner) sends risk-parameter transactions.
const $ = (id) => document.getElementById(id);

const state = {
  mode: "replay",
  equity: null, pnl: null, held: null, price: null,
  decisions: [],
  risk: { maxTrade: 1000, stopLossBps: 500, dailyCap: 2000, halted: false },
  provider: null, signer: null, vault: null, vaultAddr: null,
};

const VAULT_ABI = [
  "function equity() view returns (uint256)",
  "function assetBalance() view returns (uint256)",
  "function baseBalance() view returns (uint256)",
  "function totalDeposited() view returns (uint256)",
  "function maxTradeSize() view returns (uint256)",
  "function stopLossBps() view returns (uint256)",
  "function dailyLossCap() view returns (uint256)",
  "function tradingHalted() view returns (bool)",
  "function owner() view returns (address)",
  "function primaryPool() view returns (address)",
  "function setRiskParams(uint256,uint256,uint256)",
  "function setKillSwitch(bool)",
  "event Decision(address indexed agent, string summary, int256 signalBps)",
];
const POOL_ABI = ["function spotPrice() view returns (uint256)"];

function renderStats() {
  $("equity").textContent = state.equity == null ? "—" : state.equity.toFixed(2);
  const pnlEl = $("pnl");
  pnlEl.textContent = state.pnl == null ? "—" : `${state.pnl >= 0 ? "+" : ""}${state.pnl.toFixed(2)}`;
  pnlEl.className = state.pnl == null ? "" : state.pnl >= 0 ? "pos" : "neg";
  $("held").textContent = state.held == null ? "—" : state.held.toFixed(2);
  $("price").textContent = state.price == null ? "—" : state.price.toFixed(2);
  $("maxTrade").textContent = state.risk.maxTrade.toLocaleString();
  $("stopLoss").textContent = `${state.risk.stopLossBps / 100}%`;
  $("dailyCap").textContent = state.risk.dailyCap.toLocaleString();
  $("kill").textContent = state.risk.halted ? "ON — trading halted" : "OFF";
}

function drawChart(points) {
  const c = $("chart"), ctx = c.getContext("2d");
  ctx.clearRect(0, 0, c.width, c.height);
  if (!points || points.length < 2) return;
  const vals = points.map((p) => p.equity);
  const min = Math.min(...vals) * 0.999, max = Math.max(...vals) * 1.001;
  ctx.strokeStyle = "#ffb454"; ctx.lineWidth = 2; ctx.beginPath();
  points.forEach((p, i) => {
    const x = (i / (points.length - 1)) * (c.width - 20) + 10;
    const y = c.height - 15 - ((p.equity - min) / (max - min)) * (c.height - 30);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = "#8fa3bd"; ctx.font = "11px sans-serif";
  ctx.fillText(`equity ${min.toFixed(0)} – ${max.toFixed(0)} tUSDT`, 10, 14);
}

function renderFeed() {
  $("feed").innerHTML = state.decisions.length
    ? state.decisions.map((d) => `<div><small>${d.time || ""} · signal ${d.signalBps} bps</small>${d.summary}</div>`).join("")
    : "<div><small>—</small>No decisions yet.</div>";
}

function botSay(text) {
  const log = $("chatlog");
  log.innerHTML += `<div class="bot"><span>${text}</span></div>`;
  log.scrollTop = log.scrollHeight;
}
function meSay(text) {
  const log = $("chatlog");
  log.innerHTML += `<div class="me"><span>${text}</span></div>`;
  log.scrollTop = log.scrollHeight;
}

// ---------- Replay mode ----------
async function loadReplay() {
  try {
    const res = await fetch("demo-data.json");
    const data = await res.json();
    state.decisions = [];
    renderFeed();
    const curve = data.equityCurve;
    drawChart(curve);
    const final = curve[curve.length - 1];
    state.equity = data.finalEquity;
    state.pnl = data.pnl;
    state.held = 0;
    state.price = null;
    renderStats();
    // Reveal decisions one by one for a "live" feel.
    let i = 0;
    const timer = setInterval(() => {
      if (i >= data.decisions.length) { clearInterval(timer); return; }
      state.decisions = [...state.decisions, data.decisions[i]];
      renderFeed();
      i++;
    }, 900);
    botSay(`Replay loaded: deposit 10,000 tUSDT, final equity ${data.finalEquity.toFixed(2)} (${data.pnl >= 0 ? "+" : ""}${data.pnl.toFixed(2)}). The run ends with the on-chain stop-loss firing after a whale dump — ask me “why did you sell?”`);
    window._replay = data;
  } catch (e) {
    botSay("Could not load demo-data.json — run `npm run demo` first to generate it.");
  }
}

// ---------- Live mode ----------
async function connectLive() {
  if (!window.ethereum) { botSay("No wallet found. Install MetaMask and add HSK testnet (chainId 133)."); return; }
  const addr = prompt("AgentVault contract address:", window._replay?.contracts?.vault || "");
  if (!addr) return;
  state.provider = new ethers.BrowserProvider(window.ethereum);
  state.signer = await state.provider.getSigner();
  state.vaultAddr = addr;
  state.vault = new ethers.Contract(addr, VAULT_ABI, state.provider);
  const poolAddr = await state.vault.primaryPool();
  const pool = new ethers.Contract(poolAddr, POOL_ABI, state.provider);
  const F = (x) => Number(ethers.formatEther(x));
  state.equity = F(await state.vault.equity());
  state.held = F(await state.vault.assetBalance());
  const dep = F(await state.vault.totalDeposited());
  state.pnl = state.equity - dep;
  state.price = F(await pool.spotPrice());
  state.risk = {
    maxTrade: F(await state.vault.maxTradeSize()),
    stopLossBps: Number(await state.vault.stopLossBps()),
    dailyCap: F(await state.vault.dailyLossCap()),
    halted: await state.vault.tradingHalted(),
  };
  renderStats();
  botSay(`Connected. Vault ${addr.slice(0, 10)}… equity ${state.equity.toFixed(2)} tUSDT, holding ${state.held.toFixed(2)} mHSK.`);
  // Live decision feed from on-chain Decision events.
  state.vault.on("Decision", (agent, summary, signalBps) => {
    state.decisions = [...state.decisions, { summary, signalBps: Number(signalBps), time: new Date().toLocaleTimeString() }];
    renderFeed();
  });
}

async function applyRisk(preset) {
  const presets = {
    conservative: { maxTrade: 250, stopLossBps: 300, dailyCap: 500 },
    balanced: { maxTrade: 1000, stopLossBps: 500, dailyCap: 2000 },
  };
  const p = presets[preset];
  state.risk = { ...state.risk, maxTrade: p.maxTrade, stopLossBps: p.stopLossBps, dailyCap: p.dailyCap };
  renderStats();
  if (state.mode === "live" && state.vault) {
    try {
      const v = state.vault.connect(state.signer);
      const tx = await v.setRiskParams(ethers.parseEther(String(p.maxTrade)), p.stopLossBps, ethers.parseEther(String(p.dailyCap)));
      await tx.wait();
      botSay(`Risk set to ${preset} on-chain (tx confirmed): max trade ${p.maxTrade}, stop-loss ${p.stopLossBps / 100}%, daily cap ${p.dailyCap}.`);
      return;
    } catch (e) {
      botSay(`Could not set risk on-chain (${e.shortMessage || e.message}) — only the vault owner can. Display updated locally.`);
      return;
    }
  }
  botSay(`Risk policy set to ${preset}: max trade ${p.maxTrade} tUSDT, stop-loss ${p.stopLossBps / 100}%, daily loss cap ${p.dailyCap} tUSDT. The vault contract enforces these — I can't exceed them.`);
}

async function toggleKill() {
  state.risk.halted = !state.risk.halted;
  renderStats();
  if (state.mode === "live" && state.vault) {
    try {
      const tx = await state.vault.connect(state.signer).setKillSwitch(state.risk.halted);
      await tx.wait();
      botSay(`Kill-switch ${state.risk.halted ? "ON" : "OFF"} on-chain.`);
      return;
    } catch (e) {
      botSay(`Kill-switch tx failed (${e.shortMessage || e.message}) — owner only. Display updated locally.`);
      return;
    }
  }
  botSay(state.risk.halted ? "Kill-switch ON (display). On-chain, this blocks every agentTrade until you release it." : "Kill-switch OFF (display).");
}

// ---------- Chat ----------
function answer(qRaw) {
  const q = qRaw.toLowerCase();
  const last = state.decisions[state.decisions.length - 1];
  if (q.includes("position") || q.includes("holding") || q.includes("holdings"))
    return state.held == null ? "No live position data in this mode yet." : `Currently holding ${state.held.toFixed(2)} mHSK. Equity is ${state.equity?.toFixed(2)} tUSDT${state.price ? `, pool price ${state.price.toFixed(2)}` : ""}.`;
  if (q.includes("p&l") || q.includes("pnl") || q.includes("profit") || q.includes("loss"))
    return state.pnl == null ? "No P&L data yet." : `Net P&L is ${state.pnl >= 0 ? "+" : ""}${state.pnl.toFixed(2)} tUSDT against deposits. My risk budget: I stop for the day at ${state.risk.dailyCap} tUSDT of losses, enforced by the vault.`;
  if (q.includes("why") && (q.includes("buy") || q.includes("sell") || q.includes("trade")))
    return last ? `My last logged decision: “${last.summary}” (signal ${last.signalBps} bps). Every decision is written on-chain via the vault's Decision event, so you can audit my reasoning.` : "I haven't traded yet in this session.";
  if (q.includes("conservative")) { applyRisk("conservative"); return null; }
  if (q.includes("balanced") || q.includes("aggressive")) { applyRisk("balanced"); return null; }
  if (q.includes("pause") || q.includes("stop trading") || q.includes("halt")) { if (!state.risk.halted) toggleKill(); else botSay("Already halted."); return null; }
  if (q.includes("resume") || q.includes("start trading")) { if (state.risk.halted) toggleKill(); else botSay("Trading is already enabled."); return null; }
  if (q.includes("risk"))
    return `Current policy: max ${state.risk.maxTrade} tUSDT per trade, stop-loss at ${state.risk.stopLossBps / 100}% drawdown, daily loss cap ${state.risk.dailyCap} tUSDT, kill-switch ${state.risk.halted ? "ON" : "OFF"}. These live in the AgentVault contract — I literally cannot override them.`;
  if (q.includes("stop-loss") || q.includes("stop loss"))
    return `If my position falls ${state.risk.stopLossBps / 100}% below its average entry, the vault blocks all normal trades and the only action left to me is executeStopLoss() — a full exit. In the demo replay you can watch exactly that happen after the whale dump.`;
  return "I can report positions and P&L, explain my logged decisions, and take risk instructions like “set risk to conservative” or “pause trading”. The vault contract enforces every limit on-chain.";
}

$("chatSend").onclick = () => {
  const v = $("chatIn").value.trim();
  if (!v) return;
  meSay(v);
  $("chatIn").value = "";
  const a = answer(v);
  if (a) botSay(a);
};
$("chatIn").addEventListener("keydown", (e) => { if (e.key === "Enter") $("chatSend").click(); });
$("conservativeBtn").onclick = () => applyRisk("conservative");
$("balancedBtn").onclick = () => applyRisk("balanced");
$("killBtn").onclick = () => toggleKill();
$("mode").onchange = (e) => {
  state.mode = e.target.value;
  $("connectBtn").style.display = state.mode === "live" ? "" : "none";
  if (state.mode === "replay") loadReplay();
};
$("connectBtn").onclick = connectLive;

renderStats();
loadReplay();
