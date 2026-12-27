# bfire-mcp

v1 Node MCP server for agentic ₿Fire trading. It speaks MCP over **stdio**, reuses `src/protocol/` and `src/ark/` from this repo, and keeps agent state on disk instead of browser `localStorage`.

Spend tools default to **`dry_run: true`**. v1 can publish listings and encrypted trade offers when `dry_run: false` and owner policy passes. Escrow lock and settlement stay planning-only: the server computes the exact sat math, then the human or the ₿Fire app signs spends.

The MCP server never becomes an arbiter.

## Setup

From the repo root:

```bash
cd packages/bfire-mcp
npm install
npm test
npm run build
npm start
```

`npm start` runs `dist/index.js`. For TypeScript without a rebuild, use `npm run dev`.

State lives in `~/.bfire-mcp/` by default:

- `state.json` — agent identity, local trades, recovery checkpoints
- `policy.json` — owner spend caps (created on first start if missing)

## Environment variables

| Variable | Purpose |
| --- | --- |
| `BFIRE_MCP_STATE_DIR` | Directory for `state.json` and `policy.json`. Default `~/.bfire-mcp`. |
| `BFIRE_MCP_NOSTR_NSEC` | Agent Nostr recovery key (`nsec1…`). If omitted, the server generates a key and stores it in `state.json`. |
| `BFIRE_MCP_PAYOUT_LUD16` | Payout Lightning Address (`lud16`) used when a tool omits `lud16`. |
| `BFIRE_MCP_NWC_URL` | Optional Nostr Wallet Connect URL. v1 records that NWC is configured; it does not move sats. |
| `BFIRE_MCP_MAX_TRADE_SATS` | Overrides `max_trade_sats`. |
| `BFIRE_MCP_MAX_AUTO_DISCOUNT_PCT` | Overrides `max_auto_discount_pct`. |
| `BFIRE_MCP_REQUIRE_HUMAN_APPROVAL_ABOVE_SATS` | Overrides `require_human_approval_above_sats`. |
| `BFIRE_MCP_ALLOWED_FORFEIT_ADDRESSES` | Comma-separated Lightning Addresses. |

Keep `state.json` private. It can contain the agent `secretHex` and per-trade keys.

## `policy.json`

```json
{
  "max_trade_sats": 100000,
  "max_auto_discount_pct": 10,
  "require_human_approval_above_sats": 25000,
  "allowed_forfeit_addresses": [
    "bfire@ambosspay.com",
    "opensats@npub.cash"
  ],
  "payout_lightning_address": "you@wallet.example"
}
```

Live actions that lock more than `require_human_approval_above_sats` need `human_approved: true`. Discounts above `max_auto_discount_pct` fail policy. Forfeit destinations must be on the allow list. The mainnet default remains `bfire@ambosspay.com`.

## Tools

Read / discovery:

- `bfire_search_listings` (alias `bfire_list_listings`)
- `bfire_get_listing`
- `bfire_list_trades`
- `bfire_get_trade`
- `bfire_get_policy`

Listings and trades:

- `bfire_create_listing` — `kind 30402`, `dry_run` default `true`
- `bfire_start_trade` — `trade.offer`, `dry_run` default `true`
- `bfire_send_message` (aliases `bfire_send_chat`, `bfire_update_delivery`)

Planning (safe by default):

- `bfire_plan_escrow` (aliases `bfire_fund_escrow`, `bfire_lock_escrow`)
- `bfire_plan_settlement` (aliases `bfire_negotiate_discount`, `bfire_confirm_release`, `bfire_mutual_cancel`)

Protocol mapping, envelope types, and confirmation gates are documented at [/docs/mcp](https://bfire.org/docs/mcp).

## Claude Desktop

```json
{
  "mcpServers": {
    "bfire": {
      "command": "node",
      "args": ["/absolute/path/to/bfire/packages/bfire-mcp/dist/index.js"],
      "env": {
        "BFIRE_MCP_STATE_DIR": "/absolute/path/to/.bfire-mcp",
        "BFIRE_MCP_PAYOUT_LUD16": "you@wallet.example"
      }
    }
  }
}
```

## Cursor

In Cursor MCP settings, add the same stdio server:

```json
{
  "mcpServers": {
    "bfire": {
      "command": "node",
      "args": ["/absolute/path/to/bfire/packages/bfire-mcp/dist/index.js"],
      "env": {
        "BFIRE_MCP_PAYOUT_LUD16": "you@wallet.example"
      }
    }
  }
}
```

Build first (`npm run build` in `packages/bfire-mcp`) so `dist/index.js` exists.
