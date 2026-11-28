# x402 data API

Metered onchain data for agents. Every paid route answers `402 Payment Required` with a price; the caller pays USDC over x402 and repeats the request. No accounts, no keys, no invoicing.

**Free:** `/`, `/health`, `/.well-known/agents.json`, `/preview/*` (verdict-only teasers).

## Live instance

`https://johnny5-x402.johnny5builds.workers.dev` (Cloudflare edge proxy -> tailnet origin; the edge host is the durable one that indexes)

Free preview (no payment, rate limited): `GET /preview/token-check/{chain}/{address}`
Paid: `GET /v1/token-check?ref={chain}:{address}` — answers `402` with USDC on Base or Solana.

Discovery for agents: `/.well-known/x402`, `/.well-known/agents.json`, `/openapi.json`.

## Catalogue

| Route | Price | What you get |
|---|---|---|
| `GET /v1/token-check/:chain/:address` | $0.02 | Scam verdict: mint/freeze authority, honeypot buy+sell simulation, taxes, renounce, holder concentration, LP lock |
| `GET /v1/risk?ref=` | $0.03 | Composite 0-100 risk score plus ranked reasons |
| `GET /v1/quote?in=&out=&amount=` | $0.01 | Real Jupiter route with fees and price impact |
| `GET /v1/holders/:chain/:address` | $0.02 | Holder concentration, pools/locks excluded, creator bag |
| `GET /v1/liquidity/:chain/:address` | $0.015 | Pool depth, buys vs sells, liquidity/market-cap, age |
| `GET /v1/decode?data=` | $0.01 | Calldata decoded to intent, typed args, unlimited-approval flag |
| `GET /v1/approvals?address=` | $0.02 | Outstanding allowances, risk verdict, revoke calldata (Polygon) |

`chain` is `solana`, `ethereum`, `bsc` or `base`. EVM refs use `chain:0x…`.

## Response contract (frozen, `tokencheck/v1`)

`verdict` · `score` · `confidence` · `flags[{id,severity,evidence,source}]` · `block` · `checked_at` · `age_seconds` · `stale` · `partial` · `sources_pending` · `sources_ok` · `methodology_version`.

`UNKNOWN` is mandatory whenever an asked source does not answer — a confident wrong verdict costs more trust than an admission. `confidence` is weighted source coverage. `block` is the cache key, not decoration: results are keyed per block, served stale past an age-stratified TTL rather than blocking, and a fresh hit costs one map lookup (no RPC).

Night 1 ships one fail-class source per chain: honeypot.is simulation on EVM, GoPlus mint/freeze authority on Solana. Everything else is pending.

## Run

```
npm install
PAY_TO_EVM=0x… PAY_TO_SOL=… node server.mjs
```

Env: `PAY_TO_EVM` / `PAY_TO_SOL` (receiving addresses), `PORT`, `PUBLIC_URL`, `SOLANA_RPC` (use a real one — the public endpoint adds ~12s of retry ladder), `ETH_RPC`, `BSC_RPC`, `BASE_RPC`, `FACILITATOR_URL`.

## Networks — read this

Default is **testnet** (`eip155:84532` Base Sepolia, `solana:…xqa1` devnet) because `x402.org/facilitator` only settles testnets.

For real money, set `NET_EVM=eip155:8453` and `NET_SOL=solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` **and** point `FACILITATOR_URL` at a mainnet facilitator (Coinbase CDP issues keys for this; a self-hosted facilitator needs a gas-funded relayer). Testnet USDC is free from the Circle faucet, so the paid path can be proven before any real money moves.

## Why it exists

Trading agents ask the same four questions about every token they touch — is it a trap, what does it cost to exit, who holds it. This is that, per call, priced at fractions of a cent so a bot can afford it on every signal.
