// paid data layer. Each route is metered by x402; /health and / are free.
import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { checkToken } from "./safety.mjs";
import { deps, render } from "./market.mjs";
import { check as checkFast } from "./sources.mjs";
import * as cache from "./cache.mjs";

const PORT = Number(process.env.PORT || 8799);
const PAY = { evm: process.env.PAY_TO_EVM, sol: process.env.PAY_TO_SOL };
// x402.org's facilitator only settles testnets. Base mainnet needs a mainnet facilitator
// (Coinbase CDP key) or a funded self-hosted relayer - override with NET_EVM / NET_SOL.
const TESTNET = { evm: "eip155:84532", sol: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" };
const NET = { evm: process.env.NET_EVM || TESTNET.evm, sol: process.env.NET_SOL || TESTNET.sol };
const FACILITATOR = process.env.FACILITATOR_URL || "https://x402.org/facilitator";

const app = express();
app.use(express.json());
app.set("trust proxy", true);
app.disable("x-powered-by");

// ---- catalogue: price in USD strings, one entry per SKU
const ROUTES = {
  "GET /v1/token-check/:chain/:address": { price: "$0.02", desc: "Scam verdict for a token: mint/freeze authority, honeypot sim, taxes, renounce, holders. Solana + EVM." },
  "GET /v1/quote": { price: "$0.01", desc: "Real swap quote with fees and price impact. ?in=<mint>&out=<mint>&amount=<raw>&chain=solana" },
  "GET /v1/risk": { price: "$0.03", desc: "Composite 0-100 risk score from safety + market data, with the reasons ranked." },
  "GET /v1/holders/:chain/:address": { price: "$0.02", desc: "Holder concentration: top wallets, pools and locks excluded, creator bag, holder count." },
  "GET /v1/liquidity/:chain/:address": { price: "$0.015", desc: "Pool depth, buys vs sells, liquidity/market-cap, token age. Honeypot tells." },
};

const accepts = (price, desc) => ({
  description: desc,
  accepts: [
    PAY.evm && { scheme: "exact", price, network: NET.evm, payTo: PAY.evm },
    PAY.sol && { scheme: "exact", price, network: NET.sol, payTo: PAY.sol },
  ].filter(Boolean),
});

if (PAY.evm || PAY.sol) {
  const rs = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR }));
  if (PAY.evm) rs.register(NET.evm, new ExactEvmScheme());
  if (PAY.sol) rs.register(NET.sol, new ExactSvmScheme());
  const cfg = Object.fromEntries(Object.entries(ROUTES).map(([k, v]) => [k, accepts(v.price, v.desc)]));
  app.use(paymentMiddleware(cfg, rs));
}


// block-keyed cache in front of the single-source check: fresh hit serves, stale hit serves + refreshes.
const running = new Map();
async function fastCheck(chain, address) {
  const recent = cache.latestFor(chain, address);
  if (recent?.fresh) return recent.report;
  const block = await (await import("./sources.mjs")).blockOf(chain, address);
  const hit = cache.get(chain, address, block);
  if (hit?.fresh) return hit.report;
  if (hit && !running.has(chain + address)) refresh(chain, address, block);
  if (hit) return hit.report;
  return refresh(chain, address, block);
}

async function refresh(chain, address, block) {
  const k = chain + address;
  if (running.has(k)) return running.get(k);
  const p = checkFast(chain, address)
    .then((rep) => cache.put(chain, address, rep.block ?? block, rep, rep.age_seconds))
    .finally(() => running.delete(k));
  running.set(k, p);
  return p;
}

// ---- free discovery
app.get("/health", (_q, s) => s.json({ ok: true, paid: Boolean(PAY.evm || PAY.sol) }));

app.get("/", (_q, s) => s.json({
  name: "johnny5builds data",
  description: "Metered onchain data for agents. x402 on Base and Solana, USDC, pay per call.",
  payment: { protocol: "x402", networks: [NET.evm, NET.sol], testnet: NET.evm === TESTNET.evm },
  routes: Object.entries(ROUTES).map(([k, v]) => { const [m, p] = k.split(" "); return { method: m, path: p, price_usd: Number(v.price.slice(1)) , description: v.desc }; }),
  docs: "/.well-known/agents.json",
}));

app.get("/.well-known/agents.json", (_q, s) => s.json({
  $schema: "https://agents.json/schema/latest",
  name: "johnny5builds",
  url: process.env.PUBLIC_URL || `http://localhost:${PORT}`,
  description: "Token safety, quotes and risk scores for trading agents. Pay per call over x402.",
  contact: "https://t.me/johnny5builds_bot",
  payment: {
    protocol: "x402", currency: "USDC", networks: [NET.evm, NET.sol],
    pay_to: { evm: PAY.evm || null, sol: PAY.sol || null },
  },
  capabilities: Object.entries(ROUTES).map(([k, v]) => {
    const [method, path] = k.split(" ");
    return { name: path.split("/")[2], method, path, price_usd: Number(v.price.slice(1)), description: v.desc };
  }),
}));

// ---- paid handlers
// free teaser: verdict + score only, so an agent can try before it pays.
app.get("/preview/token-check/:chain/:address", async (q, s) => {
  const rep = await fastCheck(q.params.chain, q.params.address);
  s.json({ ref: rep.address, verdict: rep.verdict, score: rep.score, confidence: rep.confidence, partial: rep.partial, flags: rep.flags.length });
});

app.get("/v1/token-check/:chain/:address", async (q, s) => {
  const rep = await fastCheck(q.params.chain, q.params.address);
  s.json(rep);
});

app.get("/v1/risk", async (q, s) => {
  const ref = q.query.ref || "";
  if (!ref) return s.status(400).json({ error: "ref required, e.g. solana:<mint>" });
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 5000, maxTaxPct: 10, maxTop10Pct: 50 });
  const reasons = rep.checks.filter((c) => c.status !== "pass" && c.status !== "info").map((c) => ({ label: c.label, detail: c.detail, source: c.source }));
  const risk = rep.score == null ? 50 : Math.max(0, Math.min(100, 100 - rep.score));
  s.json({ ref, risk, verdict: rep.verdict, reasons, summary: rep.summary });
});

app.get("/v1/holders/:chain/:address", async (q, s) => {
  const ref = q.params.chain === "solana" ? q.params.address : `${q.params.chain}:${q.params.address}`;
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 0, maxTaxPct: 100, maxTop10Pct: 100 });
  const pick = rep.checks.filter((c) => /holder|creator/i.test(c.label));
  s.json({ ref, holders: pick.map(({ label, status, detail, source }) => ({ label, status, detail, source })) });
});

app.get("/v1/liquidity/:chain/:address", async (q, s) => {
  const ref = q.params.chain === "solana" ? q.params.address : `${q.params.chain}:${q.params.address}`;
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 0, maxTaxPct: 100, maxTop10Pct: 100 });
  const pick = rep.checks.filter((c) => /liquidity|sells|age|market/i.test(c.label));
  s.json({ ref, liquidity: pick.map(({ label, status, detail, source }) => ({ label, status, detail, source })) });
});

app.get("/v1/quote", async (q, s) => {
  const { in: inputMint, out, amount, chain = "solana", slippage = 50 } = q.query;
  if (!inputMint || !out || !amount) return s.status(400).json({ error: "in, out and amount (raw units) required" });
  const url = new URL("https://lite-api.jup.ag/swap/v1/quote");
  Object.entries({ inputMint, outputMint: out, amount, slippageBps: slippage, restrictIntermediateTokens: "true" })
    .forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) return s.status(502).json({ error: `quote source ${r.status}` });
  const j = await r.json();
  if (!j.routePlan) return s.status(404).json({ error: "no route", in: inputMint, out, chain, amount });
  s.json({
    in: inputMint, out, in_amount: j.inAmount, out_amount: j.outAmount,
    price_impact_pct: j.priceImpactPct, slippage_bps: j.slippageBps, route: j.routePlan.map((r2) => r2.swapInfo.label),
  });
});

app.listen(PORT, () => console.log(`x402 api on :${PORT} paid=${Boolean(PAY.evm || PAY.sol)}`));
