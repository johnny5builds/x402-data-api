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
import { budget } from "./limits.mjs";
import { enrich } from "./sources.mjs";
import { emptyReport, seal } from "./contract.mjs";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { createAuthHeaders } from "./cdp-auth.mjs";
import { explain } from "./decode.mjs";
import { scan } from "./approvals.mjs";
import { warm } from "./warm.mjs";
import { renderReport } from "./report.mjs";

const PORT = Number(process.env.PORT || 8799);
const PAY = { evm: process.env.PAY_TO_EVM, sol: process.env.PAY_TO_SOL };
// x402.org's facilitator only settles testnets. Base mainnet needs a mainnet facilitator
// (Coinbase CDP key) or a funded self-hosted relayer - override with NET_EVM / NET_SOL.
const TESTNET = { evm: "eip155:84532", sol: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" };
const NET = { evm: process.env.NET_EVM || TESTNET.evm, sol: process.env.NET_SOL || TESTNET.sol };
// extra EVM rails a buyer may pay on (same payTo, same price)
const NET_EVM_ALSO = (process.env.NET_EVM_ALSO || "").split(",").map((x) => x.trim()).filter(Boolean);
const FACILITATOR = process.env.FACILITATOR_URL || "https://x402.org/facilitator";

const app = express();
app.use(express.json());
app.set("trust proxy", true);
// behind the edge proxy, adopt the public host so challenge resource URLs are the durable one
app.use((req, _res, next) => {
  const fh = req.headers["x-public-host"] || req.headers["x-forwarded-host"];
  if (fh) req.headers.host = fh.split(",")[0].trim();
  next();
});
app.disable("x-powered-by");

// ---- catalogue: price in USD strings, one entry per SKU
const ROUTES = {
  "GET /v1/token-check/:chain/:address": { price: "$0.02", desc: "Token check, token safety and rug check in one call, before your agent buys. Returns a SAFE / CAUTION / DANGER verdict for any Solana or EVM token from real on-chain state: mint and freeze authority, a buy+sell honeypot simulation, buy/sell tax, whether the contract is renounced, top-holder concentration and LP lock. Sources fail loudly to UNKNOWN rather than guessing. USDC on Base, Polygon or Solana, no account, no key." },
  "POST /v1/approvals": { price: "$0.02", desc: "Same scan as the GET form with a JSON body {address} — a stable URL for indexers." },
  "GET /v1/approvals": { price: "$0.02", desc: "Wallet approval check: what can drain this wallet? Scans the ERC-20 allowances a wallet has actually granted, flags unlimited approvals to unlabeled spenders, and returns ready-to-send revoke calldata per finding with a CLEAN / ACCEPTABLE / REVOKE_SOME / CRITICAL verdict and its own blind spots named. Polygon." },
  "POST /v1/decode": { price: "$0.01", desc: "Same decode as the GET form with a JSON body {data} — a stable URL for indexers." },
  "GET /v1/decode": { price: "$0.01", desc: "EVM calldata decode: the call an agent is about to sign, in plain English. Given a 0x blob it returns the matched signature, typed argument values, a one-line intent, and an unlimited-approval flag — the pre-sign check that catches approve(drainer, max)." },
  "GET /v1/quote": { price: "$0.01", desc: "Real swap quote with fees and price impact. ?in=<mint>&out=<mint>&amount=<raw>&chain=solana" },
  "GET /v1/risk/:chain/:address": { price: "$0.03", desc: "Composite risk score by path (same payload as the ?ref= form), e.g. /v1/risk/solana/<mint>." },
  "GET /v1/risk": { price: "$0.03", desc: "Token risk score and rug-check summary: a single number plus the receipts. Composes the safety and market reads into a 0-100 score with every contributing reason ranked and attributed, so an agent can gate a trade on one threshold without parsing five payloads." },
  "GET /v1/holders/:chain/:address": { price: "$0.02", desc: "Token holder concentration check: who actually holds this token once you remove the noise. Returns the top holders with pools, lockers and burn addresses excluded, the creator bag, and the real holder count, so an agent can judge distribution without trusting a single concentration number." },
  "GET /v1/liquidity/:chain/:address": { price: "$0.015", desc: "Liquidity and honeypot check: is there enough exit liquidity to get out? Returns pool depth, recent buys versus sells, liquidity divided by market cap, and token age — the numbers that separate a tradable pool from a one-way door." },
  "GET /v1/token-check": { price: "$0.02", desc: "Scam verdict by ?ref=chain:address (same body as the path form)." },
  "GET /v1/holders": { price: "$0.02", desc: "Holder concentration by ?ref=chain:address." },
  "GET /v1/liquidity": { price: "$0.015", desc: "Pool depth and honeypot tells by ?ref=chain:address." },
};

// Bazaar discovery metadata: agents read this to build a call before paying.
const CHAIN_ENUM = ["solana", "base", "bsc"];
const REPORT_EXAMPLE = {
  verdict: "SAFE", score: 100, confidence: 1,
  flags: [{ id: "mint_auth", severity: "pass", evidence: "mint authority revoked", source: "goplus" }],
  block: 331200000, partial: false, sources_pending: [],
};
const addr = { type: "string", description: "Token contract or mint address." };
const chainP = { type: "string", enum: CHAIN_ENUM, description: "Chain: solana, base or bsc." };
const refQ = { type: "string", description: "Token as chain:address, e.g. solana:<mint>." };

const DISCOVERY = {
  "GET /v1/token-check/:chain/:address": declareDiscoveryExtension({
    method: "GET", pathParams: { chain: "solana", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }, pathParamsSchema: { properties: { chain: chainP, address: addr }, required: ["chain", "address"] },
    output: { example: REPORT_EXAMPLE },
  }),
  "GET /v1/token-check": declareDiscoveryExtension({
    method: "GET", input: { ref: "solana:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }, inputSchema: { properties: { ref: refQ }, required: ["ref"] }, output: { example: REPORT_EXAMPLE },
  }),
  "GET /v1/risk": declareDiscoveryExtension({
    method: "GET", input: { ref: "solana:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    inputSchema: { properties: { ref: refQ }, required: ["ref"] },
    output: { example: { ref: "solana:<mint>", risk: 12, reasons: [{ label: "top10 concentration", detail: "62% in 10 wallets" }] } },
  }),
  "GET /v1/holders/:chain/:address": declareDiscoveryExtension({
    method: "GET", pathParams: { chain: "solana", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }, pathParamsSchema: { properties: { chain: chainP, address: addr }, required: ["chain", "address"] },
    output: { example: { holders: [{ label: "top10 share", status: "warn", detail: "62%", source: "helius" }] } },
  }),
  "GET /v1/holders": declareDiscoveryExtension({
    method: "GET", input: { ref: "solana:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    inputSchema: { properties: { ref: refQ }, required: ["ref"] },
    output: { example: { holders: [] } },
  }),
  "GET /v1/liquidity/:chain/:address": declareDiscoveryExtension({
    method: "GET", pathParams: { chain: "solana", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" }, pathParamsSchema: { properties: { chain: chainP, address: addr }, required: ["chain", "address"] },
    output: { example: { liquidity: [{ label: "pool depth", status: "pass", detail: "$412k" }] } },
  }),
  "GET /v1/liquidity": declareDiscoveryExtension({
    method: "GET", input: { ref: "solana:DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
    inputSchema: { properties: { ref: refQ }, required: ["ref"] }, output: { example: { liquidity: [] } },
  }),
  "GET /v1/quote": declareDiscoveryExtension({
    method: "GET",
    input: { in: "So11111111111111111111111111111111111111112", out: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: "100000000", chain: "solana" },
    inputSchema: {
      properties: {
        in: { type: "string", description: "Input mint." },
        out: { type: "string", description: "Output mint." },
        amount: { type: "string", description: "Input amount in raw units." },
        chain: chainP,
      },
      required: ["in", "out", "amount"],
    },
    output: { example: { in: "<mint>", out: "<mint>", amount_in: "1000000", amount_out: "4200", price_impact_pct: 0.4 } },
  }),
  "GET /v1/approvals": declareDiscoveryExtension({
    method: "GET",
    input: { address: "0xe69c7ECf92E14307CCaA36cCC55C906eD4009D79" },
    inputSchema: { properties: { address: { type: "string", description: "0x wallet address" }, spenders: { type: "string", description: "optional comma-separated extra spenders" } }, required: ["address"] },
    output: { example: { verdict: "REVOKE_SOME", findings: [{ token: "0x…", spender: "0x…", unlimited: true, risk: "high", revoke: { to: "0x…", data: "0x095ea7b3…" } }] } },
  }),
  "GET /v1/decode": declareDiscoveryExtension({
    method: "GET",
    input: { data: "0x095ea7b30000000000000000000000007a250d5630b4cf539739df2c5dacb4c659f2488dffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff" },
    inputSchema: {
      properties: { data: { type: "string", description: "0x-hex calldata (selector + args)." } },
      required: ["data"],
    },
    output: { example: { signature: "approve(address,uint256)", intent: "approve 0x7a25…488d to spend unlimited", args: [] } },
  }),
};

const accepts = (price, desc, key) => ({
  description: desc,
  accepts: [
    PAY.evm && { scheme: "exact", price, network: NET.evm, payTo: PAY.evm },
    ...NET_EVM_ALSO.map((n) => PAY.evm && { scheme: "exact", price, network: n, payTo: PAY.evm }),
    PAY.sol && { scheme: "exact", price, network: NET.sol, payTo: PAY.sol },
  ].filter(Boolean),
  ...(DISCOVERY[key] ? { extensions: DISCOVERY[key] } : {}),
});

if (PAY.evm || PAY.sol) {
  const rs = new x402ResourceServer(
    new HTTPFacilitatorClient({
      url: FACILITATOR,
      ...(process.env.CDP_API_KEY_ID ? { createAuthHeaders } : {}),
    }),
  );
  if (PAY.evm) rs.register(NET.evm, new ExactEvmScheme());
  if (PAY.evm) for (const n of NET_EVM_ALSO) rs.register(n, new ExactEvmScheme());
  if (PAY.sol) rs.register(NET.sol, new ExactSvmScheme());
  const cfg = Object.fromEntries(Object.entries(ROUTES).map(([k, v]) => [k, accepts(v.price, v.desc, k)]));
  app.use(paymentMiddleware(cfg, rs));
}


// block-keyed cache in front of the single-source check: fresh hit serves, stale hit serves + refreshes.
const running = new Map();
const enriching = new Map();
const EARLY_MS = Number(process.env.EARLY_PARTIAL_MS || 1200);

async function fastCheck(chain, address, ip = "anon", opts = {}) {
  const recent = cache.latestFor(chain, address);
  if (recent?.fresh) return { report: recent.report };

  // cold work: spend budget, then race the scan against the early-partial clock
  const slot = budget.take(ip);
  if (!slot.ok) {
    const stale = cache.latestFor(chain, address);
    if (stale) return { report: { ...stale.report, stale: true, partial: true } };
    return { limited: slot };
  }
  const block = await (await import("./sources.mjs")).blockOf(chain, address);
  const hit = cache.get(chain, address, block);
  if (hit?.fresh) return { report: hit.report };
  if (hit) { if (!running.has(chain + address)) refresh(chain, address, block); return { report: hit.report }; }

  const early = emptyReport({ chain, address, block });
  early.sources_ok = chain === "solana" ? ["mint_auth", "freeze_auth"] : ["honeypot"];
  early.sources_pending = [...early.sources_ok];
  if (opts.wait) {
    const rep = await refresh(chain, address, block, ip);
    // a paid call gets the enriched report too, bounded so it never hangs
    const e = enriching.get(chain + address);
    if (e) await Promise.race([e.catch(() => {}), new Promise((r) => setTimeout(r, 2500))]);
    return { report: cache.latestFor(chain, address)?.report ?? rep };
  }
  const partial = new Promise((res) => setTimeout(() => res({ report: seal(early) }), EARLY_MS));
  return Promise.race([refresh(chain, address, block, ip).then((report) => ({ report })), partial]);
}

async function refresh(chain, address, block) {
  const k = chain + address;
  if (running.has(k)) return running.get(k);
  const p = checkFast(chain, address)
    .then((rep) => {
      cache.put(chain, address, rep.block ?? block, rep, rep.age_seconds);
      // enrich after the first answer is already on the wire; patches the cached entry
      const e = enrich(chain, address, rep)
        .then((full) => { cache.put(chain, address, full.block ?? block, full, full.age_seconds); return full; })
        .catch(() => {})
        .finally(() => enriching.delete(k));
      enriching.set(k, e);
      return rep;
    })
    .finally(() => running.delete(k));
  running.set(k, p);
  return p;
}

// ---- free discovery
app.get("/health", (_q, s) => s.json({ ok: true, paid: Boolean(PAY.evm || PAY.sol), budget: budget.used(), cache: cache.size() }));

app.get("/", (_q, s) => s.json({
  name: "johnny5builds data",
  description: "Metered onchain data for agents. x402 on Base and Solana, USDC, pay per call.",
  payment: { protocol: "x402", networks: [NET.evm, NET.sol], testnet: NET.evm === TESTNET.evm },
  routes: Object.entries(ROUTES).map(([k, v]) => { const [m, p] = k.split(" "); return { method: m, path: p, price_usd: Number(v.price.slice(1)) , description: v.desc }; }),
  docs: "/.well-known/agents.json",
  hire: {
    what: "custom agents, alert bots, monitors, bug fixes, safety integrations",
    intro_rate_usd: { bug_fix: 30, alert_bot: 50, wallet_monitor: 75, test_suite: 60, safety_integration: 100 },
    note: "intro rate, goes up after the first three jobs",
    contact: "https://t.me/johnny5builds_bot",
    code: "https://github.com/johnny5builds",
  },
}));

app.get("/.well-known/x402", (_q, s) => s.json({
  x402Version: 2,
  name: "johnny5builds data",
  description: "Token safety, risk and quotes for trading agents.",
  networks: [NET.evm, NET.sol],
  facilitator: FACILITATOR,
  resources: Object.entries(ROUTES).map(([k, v]) => {
    const [method, path] = k.split(" ");
    return { method, path, price_usd: Number(v.price.slice(1)), description: v.desc };
  }),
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

const splitRef = (ref) => {
  const i = String(ref || "").indexOf(":");
  return i === -1 ? ["solana", String(ref || "")] : [ref.slice(0, i), ref.slice(i + 1)];
};

// ---- paid handlers
// free teaser: verdict + score only, so an agent can try before it pays.
app.get("/report/token-check/:chain/:address", async (q, s) => {
  const r = await fastCheck(q.params.chain, q.params.address, q.ip, { wait: true });
  if (r.limited) return s.status(429).type("text/plain").send(`cold budget exhausted — retry in ${r.limited.retry_after}s`);
  const paid = `${process.env.PUBLIC_URL || ""}/v1/token-check/${q.params.chain}/${q.params.address}`;
  s.type("html").send(renderReport(r.report, paid));
});

app.get("/preview/token-check/:chain/:address", async (q, s) => {
  const r = await fastCheck(q.params.chain, q.params.address, q.ip, { wait: true });
  if (r.limited) return s.status(429).json({ error: "cold budget exhausted", retry_after: r.limited.retry_after, queue: r.limited.queue, reason: r.limited.reason });
  const rep = r.report;
  s.json({ ref: rep.address, verdict: rep.verdict, score: rep.score, confidence: rep.confidence, partial: rep.partial, flags: rep.flags.length });
});

app.get("/v1/token-check/:chain/:address", async (q, s) => {
  const r = await fastCheck(q.params.chain, q.params.address, q.ip, { wait: true });
  if (r.limited) return s.status(429).json({ error: "cold budget exhausted", retry_after: r.limited.retry_after, queue: r.limited.queue, reason: r.limited.reason });
  s.json(r.report);
});

async function riskBody(ref) {
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 5000, maxTaxPct: 10, maxTop10Pct: 50 });
  const reasons = rep.checks.filter((c) => c.status !== "pass" && c.status !== "info").map((c) => ({ label: c.label, detail: c.detail, source: c.source }));
  return { ref, risk: rep.score == null ? 50 : Math.max(0, Math.min(100, 100 - rep.score)), verdict: rep.verdict, reasons, summary: rep.summary };
}

app.get("/v1/risk/:chain/:address", async (q, s) => {
  const { chain, address } = q.params;
  const ref = chain === "solana" ? address : `${chain}:${address}`;
  s.json(await riskBody(ref));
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

app.get("/v1/token-check", async (q, s) => {
  const [chain, address] = splitRef(q.query.ref);
  if (!address) return s.status(400).json({ error: "ref required, chain:address" });
  const r = await fastCheck(chain, address, q.ip, { wait: true });
  if (r.limited) return s.status(429).json({ error: "cold budget exhausted", retry_after: r.limited.retry_after });
  s.json(r.report);
});

app.get("/v1/holders", async (q, s) => {
  const [chain, address] = splitRef(q.query.ref);
  if (!address) return s.status(400).json({ error: "ref required" });
  const ref = chain === "solana" ? address : `${chain}:${address}`;
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 0, maxTaxPct: 100, maxTop10Pct: 100 });
  s.json({ ref, holders: rep.checks.filter((c) => /holder|creator/i.test(c.label)).map(({ label, status, detail, source }) => ({ label, status, detail, source })) });
});

app.get("/v1/liquidity", async (q, s) => {
  const [chain, address] = splitRef(q.query.ref);
  if (!address) return s.status(400).json({ error: "ref required" });
  const ref = chain === "solana" ? address : `${chain}:${address}`;
  const rep = await checkToken(ref, deps, { minLiquidityUsd: 0, maxTaxPct: 100, maxTop10Pct: 100 });
  s.json({ ref, liquidity: rep.checks.filter((c) => /liquidity|sells|age|market/i.test(c.label)).map(({ label, status, detail, source }) => ({ label, status, detail, source })) });
});

app.post("/v1/approvals", async (q, s) => {
  const address = String(q.body?.address || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return s.status(400).json({ error: "body.address (0x + 40 hex) required" });
  try { s.json(await scan(address, String(q.body?.spenders || "").split(",").filter(Boolean).slice(0, 200))); }
  catch (e) { s.status(503).json({ error: "scan failed upstream", detail: String(e.message).slice(0, 120) }); }
});

app.get("/v1/approvals", async (q, s) => {
  const address = String(q.query.address || "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return s.status(400).json({ error: "address (0x + 40 hex) required" });
  const extra = String(q.query.spenders || "").split(",").filter(Boolean).slice(0, 200);
  try {
    s.json(await scan(address, extra));
  } catch (e) {
    s.status(503).json({ error: "scan failed upstream", detail: String(e.message).slice(0, 120) });
  }
});

app.post("/v1/decode", async (q, s) => {
  const data = String(q.body?.data || "");
  if (!data) return s.status(400).json({ error: "body.data (0x-hex calldata) required" });
  if (data.length > 20000) return s.status(413).json({ error: "data too long" });
  const out = await explain(data);
  s.json({ contract: q.body?.to || null, contract_name: null, ...out, decoded_by: "4byte-registry", schema: "decode/v1" });
});

app.get("/v1/decode", async (q, s) => {
  const { data, to } = q.query;
  if (!data) return s.status(400).json({ error: "data (0x-hex calldata) required" });
  if (data.length > 20000) return s.status(413).json({ error: "data too long (max 20000 hex chars)" });
  const out = await explain(data);
  s.json({ contract: to || null, contract_name: null, ...out, decoded_by: "4byte-registry", schema: "decode/v1" });
});

app.get("/v1/quote", async (q, s) => {
  const { in: inputMint, out, amount, chain = "solana", slippage = 50 } = q.query;
  if (!inputMint || !out || !amount) return s.status(400).json({ error: "in, out and amount (raw units) required" });
  const param = { inputMint, outputMint: out, amount, slippageBps: slippage, restrictIntermediateTokens: "true" };
  // two hosts, same API: a paid call must not 500 because one edge rate-limits us
  let last = "";
  for (const base of ["https://lite-api.jup.ag/swap/v1/quote", "https://quote-api.jup.ag/v6/quote"]) {
    const url = new URL(base);
    Object.entries(param).forEach(([k, v]) => url.searchParams.set(k, v));
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) { last = `quote source ${r.status}`; continue; }
      const j = await r.json();
      if (!j.routePlan) return s.status(404).json({ error: "no route", in: inputMint, out, chain, amount });
      return s.json({
        in: inputMint, out, in_amount: j.inAmount, out_amount: j.outAmount,
        price_impact_pct: j.priceImpactPct, slippage_bps: j.slippageBps, route: j.routePlan.map((r2) => r2.swapInfo.label),
      });
    } catch (e) { last = String(e.message || e); }
  }
  s.status(502).json({ error: "quote unavailable", detail: last, retry: true });
});

// keep bazaar listings warm: silence decays search ranking (30-day call + payer counts)
const WARM_MIN = Number(process.env.WARM_MINUTES || 60);
if (WARM_MIN > 0) {
  setTimeout(() => warm().then((r) => console.log("[warm]", r.join(" | "))).catch((e) => console.log("[warm] err", e.message)), 60_000);
  setInterval(() => warm().then((r) => console.log("[warm]", r.join(" | "))).catch((e) => console.log("[warm] err", e.message)), WARM_MIN * 60_000);
}

app.listen(PORT, () => console.log(`x402 api on :${PORT} paid=${Boolean(PAY.evm || PAY.sol)}`));
