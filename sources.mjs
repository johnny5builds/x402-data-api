// Night-1 source layer: exactly one fail-class source per chain, plus the block and token age.
// EVM -> honeypot.is (real buy+sell simulation). Solana -> GoPlus mint/freeze authority.
import { emptyReport, flag, seal, confidence, FAIL_CLASS } from "./contract.mjs";
import { rpcCall, dexOne } from "./market.mjs";

const HP = { base: "8453", ethereum: "1", bsc: "56" };

export async function blockOf(chain, address) {
  if (chain === "solana") return (await rpcCall.sol("getSlot", [{ commitment: "confirmed" }])).result;
  return parseInt(await rpcCall.evm(chain, "eth_blockNumber", []), 16);
}

async function evm(chain, address, rep) {
  const cid = HP[chain];
  if (!cid) throw new Error(`no simulation for ${chain}`);
  const r = await fetch(`https://api.honeypot.is/v2/IsHoneypot?address=${address}&chainID=${cid}`, { signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error(`honeypot.is ${r.status}`);
  const j = await r.json();
  if (!j.simulationResult && !j.honeypotResult) throw new Error("no simulation data for this address");
  const sim = j.simulationResult || {};
  if (j.honeypotResult?.isHoneypot)
    flag(rep, { id: "honeypot", severity: "fail", evidence: `Simulated sell failed${j.honeypotResult.honeypotReason ? `: ${j.honeypotResult.honeypotReason}` : ""}.`, source: "honeypot.is" });
  else flag(rep, { id: "honeypot", severity: "pass", evidence: "Simulated buy and sell both succeeded.", source: "honeypot.is" });

  const worst = Math.max(sim.buyTax || 0, sim.sellTax || 0);
  if (worst || j.honeypotResult)
    flag(rep, { id: "tax", severity: worst >= 30 ? "fail" : worst > 10 ? "warn" : "info", evidence: `Buy ${(sim.buyTax || 0).toFixed(1)}%, sell ${(sim.sellTax || 0).toFixed(1)}%.`, source: "honeypot.is" });
  if (j.contractCode && j.contractCode.openSource === false && j.contractCode.rootOpenSource === true)
    flag(rep, { id: "sourcify", severity: "fail", evidence: "Verified token calls an unverified contract on trade.", source: "honeypot.is" });
  if (Number(j.flags?.highFailRate) || /high_fail/i.test(JSON.stringify(j.flags || {})))
    flag(rep, { id: "holders", severity: "fail", evidence: "A large share of real holders cannot sell.", source: "honeypot.is holder analysis" });
}

async function solana(address, rep) {
  const r = await fetch(`https://api.gopluslabs.io/api/v1/solana/token_security?contract_addresses=${address}`, {
    headers: { accept: "application/json" }, signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw new Error(`goplus ${r.status}`);
  const g = (await r.json())?.result?.[address];
  if (!g) throw new Error("goplus has no record");
  const on = (x) => String(x?.status ?? x) === "1";
  const trusted = on(g.trusted_token);
  flag(rep, { id: "mint_auth", severity: on(g.mintable) ? (trusted ? "info" : "fail") : "pass", evidence: on(g.mintable) ? "Mint authority is live." : "Mint authority revoked.", source: "goplus" });
  flag(rep, { id: "freeze_auth", severity: on(g.freezable) ? (trusted ? "info" : "fail") : "pass", evidence: on(g.freezable) ? "Freeze authority is live." : "No freeze authority.", source: "goplus" });
  if (on(g.balance_mutable_authority)) flag(rep, { id: "holders", severity: "fail", evidence: "Permanent delegate can move tokens from any wallet.", source: "goplus" });
  if (on(g.closable)) flag(rep, { id: "liquidity", severity: "warn", evidence: "Mint account can be closed.", source: "goplus" });
  if (String(g.mintable) === "1" && String(g.freezable) === "1") flag(rep, { id: "holders", severity: "warn", evidence: "Mint and freeze both live.", source: "goplus" });
  rep.name = g.metadata?.name || rep.name;
  rep.symbol = g.metadata?.symbol || rep.symbol;
}

export async function check(chain, address) {
  const block = await blockOf(chain, address);
  const rep = emptyReport({ chain, address, block });
  rep.sources_ok = chain === "solana" ? ["mint_auth", "freeze_auth"] : ["honeypot"];

  const pair = await dexOne(chain, address).catch(() => null);
  if (pair?.pairCreatedAt) rep.age_seconds = Math.round((Date.now() - pair.pairCreatedAt) / 1000);
  rep.name = pair?.baseToken?.name || rep.name;
  rep.symbol = pair?.baseToken?.symbol || rep.symbol;

  try {
    if (chain === "solana") await solana(address, rep);
    else await evm(chain, address, rep);
  } catch (e) {
    flag(rep, { id: rep.sources_ok[0], severity: "unknown", evidence: `${rep.sources_ok[0]} did not answer (${e.message}).`, source: "source error" });
  }

  const answered = [...new Set(rep.flags.filter((f) => f.severity !== "unknown").map((f) => f.id))].filter((id) => FAIL_CLASS.includes(id));
  rep.confidence = confidence(rep.sources_ok, answered);
  rep.sources_pending = rep.sources_ok.filter((id) => !answered.includes(id));
  return seal(rep);
}
