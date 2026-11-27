# x402 data API

Metered onchain data for agents. Every paid route answers `402 Payment Required` with a price; the caller pays USDC over x402 and repeats the request. No accounts, no keys, no invoicing.

**Free:** `/`, `/health`, `/.well-known/agents.json`, `/preview/*` (verdict-only teasers).

## Catalogue

| Route | Price | What you get |
|---|---|---|
| `GET /v1/token-check/:chain/:address` | $0.02 | Scam verdict: mint/freeze authority, honeypot buy+sell simulation, taxes, renounce, holder concentration, LP lock |
| `GET /v1/risk?ref=` | $0.03 | Composite 0-100 risk score plus ranked reasons |
| `GET /v1/quote?in=&out=&amount=` | $0.01 | Real Jupiter route with fees and price impact |
| `GET /v1/holders/:chain/:address` | $0.02 | Holder concentration, pools/locks excluded, creator bag |
| `GET /v1/liquidity/:chain/:address` | $0.015 | Pool depth, buys vs sells, liquidity/market-cap, age |

`chain` is `solana`, `ethereum`, `bsc` or `base`. EVM refs use `chain:0x…`.

## Run

```
npm install
PAY_TO_EVM=0x… PAY_TO_SOL=… node server.mjs
```

Env: `PAY_TO_EVM` / `PAY_TO_SOL` (receiving addresses), `PORT`, `PUBLIC_URL`, `SOLANA_RPC`, `ETH_RPC`, `BSC_RPC`, `BASE_RPC`, `FACILITATOR_URL`.

## Networks — read this

Default is **testnet** (`eip155:84532` Base Sepolia, `solana:…xqa1` devnet) because `x402.org/facilitator` only settles testnets.

For real money, set `NET_EVM=eip155:8453` and `NET_SOL=solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` **and** point `FACILITATOR_URL` at a mainnet facilitator (Coinbase CDP issues keys for this; a self-hosted facilitator needs a gas-funded relayer). Testnet USDC is free from the Circle faucet, so the paid path can be proven before any real money moves.

## Why it exists

Trading agents ask the same four questions about every token they touch — is it a trap, what does it cost to exit, who holds it. This is that, per call, priced at fractions of a cent so a bot can afford it on every signal.
