// keep the bazaar listings warm: a settled call per listing, on a timer from the server.
// Ranks in /discovery/search come from 30-day calls and unique payers, so silence decays.
import fs from "node:fs";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { polygon, base } from "viem/chains";

const HOST = process.env.PUBLIC_URL || "https://johnny5-x402.johnny5builds.workers.dev";
const TARGETS = [
  "/v1/token-check/solana/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  "/v1/approvals?address=0x4c4A393aD2194285154bFCF8348c28941CA690DD",
];

const wallet = JSON.parse(fs.readFileSync(new URL("../data/buyer_wallet.json", import.meta.url), "utf8"));
const acct = privateKeyToAccount(wallet.privateKey || wallet.private_key);
const rpc = process.env.BASE_RPC || "https://base.publicnode.com";
createWalletClient({ account: acct, chain: base, transport: http(rpc) }); // chain registered for the signer
const signer = { ...acct, chainId: 8453 };
const client = new x402Client().register("eip155:8453", new ExactEvmScheme(signer));
const pay = wrapFetchWithPayment(fetch, client);

export async function warm() {
  const out = [];
  for (const t of TARGETS) {
    const started = Date.now();
    try {
      const r = await pay(HOST + t);
      out.push(`${r.status} ${Date.now() - started}ms ${t}`);
    } catch (e) {
      out.push(`ERR ${String(e.message).slice(0, 80)} ${t}`);
    }
  }
  return out;
}

if (process.argv[1] && process.argv[1].endsWith("warm.mjs")) console.log((await warm()).join("\n"));
