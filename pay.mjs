// Paid self-test: pays the API from the buyer wallet and prints the settled answer.
// usage: node pay.mjs "<paid url>" [network]   (default network eip155:137)
import { privateKeyToAccount } from "viem/accounts";
import { polygon, base } from "viem/chains";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";
import { readFileSync } from "node:fs";

const url = process.argv[2];
if (!url) throw new Error("pass a paid url");

const { privateKey } = JSON.parse(readFileSync("C:/Users/Frank/freelance-ops/data/buyer_wallet.json", "utf8"));
const account = privateKeyToAccount(privateKey);
const chainId = Number(process.env.PAY_CHAIN_ID || 137);
const chain = chainId === 137 ? polygon : base;
const rpc = chainId === 137
  ? (process.env.POLYGON_RPC || "https://polygon-rpc.com")
  : (process.env.BASE_RPC || "https://mainnet.base.org");

// the scheme wants a bare signer: { address, signTypedData }, not a wallet client
const signer = {
  address: account.address,
  signTypedData: (args) => account.signTypedData(args),
};
const net = `eip155:${chainId}`;

const pay = wrapFetchWithPaymentFromConfig(fetch, {
  schemes: [{ network: net, client: new ExactEvmScheme(signer) }],
  spendControls: false,
});

const start = Date.now();
const res = await pay(url, { headers: { accept: "application/json" } });
const body = await res.text();
const settle = res.headers.get("x-payment-response") || res.headers.get("X-PAYMENT-RESPONSE");
console.log("status", res.status, "in", Date.now() - start, "ms");
console.log("payer", account.address);
if (settle) console.log("settlement", Buffer.from(settle, "base64").toString("utf8"));
console.log(body.slice(0, 900));
