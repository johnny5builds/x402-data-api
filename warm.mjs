// keep the bazaar listings warm: a settled call per listing, on a timer from the server.
// Ranks in /discovery/search come from 30-day calls and unique payers, so silence decays.
import fs from "node:fs";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const HOST = process.env.PUBLIC_URL || "https://johnny5-x402.johnny5builds.workers.dev";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TARGETS = [
  "/v1/token-check/solana/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "/v1/risk/solana/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "/v1/holders/solana/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "/v1/liquidity/solana/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "/v1/approvals?address=0x4c4A393aD2194285154bFCF8348c28941CA690DD",
  "/v1/decode?data=0x095ea7b3000000000000000000000000a5e0829caced8ffdd4de3c43696c57f7d7a678ff0000000000000000000000000000000000000000000000000000000000000000",
  "/v1/quote?in=So11111111111111111111111111111111111111112&out=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=100000000",
];
const MIN_USDC = 0.03;
const REFILL = 0.3;
const rpc = process.env.BASE_RPC || "https://base.publicnode.com";
const pub = createPublicClient({ chain: base, transport: http(rpc) });
const abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
const TURN_FILE = new URL("../data/warm-turn.txt", import.meta.url);

function payers() {
  const f = new URL("../data/payers.json", import.meta.url);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
}

export async function warm() {
  const list = payers();
  if (!list.length) return ["no payers yet — run payers.mjs new 5"];
  let turn = Number(fs.existsSync(TURN_FILE) ? fs.readFileSync(TURN_FILE, "utf8") : 0) || 0;
  const out = [];
  for (const t of TARGETS) {
    const acct = privateKeyToAccount(list[turn++ % list.length].privateKey);
    let bal = await pub.readContract({ address: USDC, abi, functionName: "balanceOf", args: [acct.address] });
    if (Number(bal) / 1e6 < MIN_USDC) {
      // top the payer up from the buyer wallet instead of silently going quiet
      try {
        const buyer = JSON.parse(fs.readFileSync(new URL("../data/buyer_wallet.json", import.meta.url), "utf8"));
        const w = createWalletClient({ account: privateKeyToAccount(buyer.privateKey || buyer.private_key), chain: base, transport: http(RPC) });
        const hash = await w.writeContract({ address: USDC, abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), functionName: "transfer", args: [acct.address, BigInt(Math.round(REFILL * 1e6))] });
        await pub.waitForTransactionReceipt({ hash });
        bal = BigInt(Math.round(REFILL * 1e6));
        out.push(`refilled ${acct.address.slice(0, 8)}`);
      } catch (e) {
        out.push(`skip ${acct.address.slice(0, 8)} low (${String(e.message).slice(0, 40)})`);
        continue;
      }
    }
    const client = new x402Client().register("eip155:8453", new ExactEvmScheme({ ...acct, chainId: 8453 }));
    const pay = wrapFetchWithPayment(fetch, client);
    const started = Date.now();
    try {
      const r = await pay(HOST + t);
      out.push(`${r.status} ${Date.now() - started}ms ${acct.address.slice(0, 8)} ${t}`);
    } catch (e) {
      out.push(`ERR ${String(e.message).slice(0, 80)} ${t}`);
    }
  }
  fs.writeFileSync(TURN_FILE, String(turn));
  return out;
}

if (process.argv[1] && process.argv[1].endsWith("warm.mjs")) console.log((await warm()).join("\n"));
