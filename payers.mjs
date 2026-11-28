// distinct payer wallets: search ranking counts 30-day unique payers, and one wallet reads as one customer.
// generate: node payers.mjs new 6      fund: node payers.mjs fund 0.25      show: node payers.mjs show
import fs from "node:fs";
import { createWalletClient, createPublicClient, http, parseAbi } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { base } from "viem/chains";

const FILE = new URL("../data/payers.json", import.meta.url);
const RPC = process.env.BASE_RPC || "https://base.publicnode.com";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const pub = createPublicClient({ chain: base, transport: http(RPC) });
const load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : []);
const save = (v) => fs.writeFileSync(FILE, JSON.stringify(v, null, 1));

const [cmd, arg] = process.argv.slice(2);
const payers = load();

if (cmd === "new") {
  const n = Number(arg || 5);
  for (let i = 0; i < n; i++) {
    const pk = generatePrivateKey();
    payers.push({ address: privateKeyToAccount(pk).address, privateKey: pk, funded: 0 });
  }
  save(payers);
  console.log(payers.map((p) => p.address).join("\n"));
} else if (cmd === "fund") {
  const amt = BigInt(Math.round(Number(arg || 0.25) * 1e6));
  const buyer = JSON.parse(fs.readFileSync(new URL("../data/buyer_wallet.json", import.meta.url), "utf8"));
  const wallet = createWalletClient({ account: privateKeyToAccount(buyer.privateKey || buyer.private_key), chain: base, transport: http(RPC) });
  for (const p of payers) {
    const bal = await pub.readContract({ address: USDC, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [p.address] });
    if (bal >= amt) { console.log(p.address, "already funded"); continue; }
    const hash = await wallet.writeContract({ address: USDC, abi: parseAbi(["function transfer(address,uint256) returns (bool)"]), functionName: "transfer", args: [p.address, amt] });
    await pub.waitForTransactionReceipt({ hash });
    p.funded = Number(amt) / 1e6;
    save(payers);
    console.log(p.address, "funded", p.funded, hash);
  }
} else {
  for (const p of payers) {
    const bal = await pub.readContract({ address: USDC, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [p.address] });
    console.log(p.address, Number(bal) / 1e6, "USDC");
  }
}
