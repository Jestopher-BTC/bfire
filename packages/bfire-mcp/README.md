# bfire-mcp

v1 Node MCP server for agentic ₿Fire trading. It speaks MCP over **stdio**, reuses `src/protocol/` and `src/ark/` from this repo, and keeps agent state on disk instead of browser `localStorage`.

**Live trading is disabled in v1.** `bfire-mcp` can search listings, inspect a listing or local trade, and return unsigned dry-run previews. It refuses live offer, message, escrow-funding, and settlement execution until full two-sided reply sync and out-of-band owner approval exist. A model-supplied `human_approved` flag is never treated as owner approval.

v0.3 offers are dry-run only. `bfire_v03_start_trade` and `bfire_v03_validate_offer` use `src/protocol/v03`, `src/ark/bondEscrow1` and `src/state/v03`. They do not change the v0.2 tools, and they never publish a v0.3 trade message.

Spend tools default to **`dry_run: true`**. Escrow lock and settlement stay planning-only: the server computes the exact sat math, then the human or the ₿Fire app signs spends.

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

- `state.json` — agent identity, trade key, local trades, recovery checkpoints
- `policy.json` — owner spend caps (created on first start if missing)

If `policy.json` or `state.json` exists and is malformed or fails validation, the server stops with an error. It does not fall back to a higher default spend cap, and it does not generate a new identity over a damaged state file.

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
| `BFIRE_SNAP_TO_LIST_URL` | Snap-to-List L402 endpoint. Default `https://snap.boltda.sh/v1/snap-to-list`. HTTPS required except `http://localhost` / `http://127.0.0.1`. |

Keep `state.json` private. It can contain the agent `secretHex`, trade secret, and per-trade keys.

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

Discounts above `max_auto_discount_pct` fail policy. Forfeit destinations must be on the allow list. The mainnet default remains `bfire@ambosspay.com`. Live locks above `require_human_approval_above_sats` cannot proceed in v1, because owner approval is out of band and is not implemented yet.

## Tools

Read / discovery:

- `bfire_search_listings` (alias `bfire_list_listings`)
- `bfire_get_listing`
- `bfire_list_trades`
- `bfire_get_trade`
- `bfire_get_policy`

Listings and trades:

- `bfire_create_listing` — `kind 30402` with the required `tp` trade-key tag. Optional `restock: true` keeps the listing live after offers and locked trades. `dry_run` default `true` returns an **unsigned** event preview.
- `snap_to_list` — send 1–5 local JPEG/PNG/WebP paths or raw base64 photos to the live Snap-to-List L402 service. On HTTP 402 the tool returns `status: "payment_required"` with the invoice and macaroon. Pay out of band (Amazap, NWC, Amboss Checkout, or any Lightning wallet). This tool never auto-spends from an Arkade wallet; the beta-solver 335-sat minimum is above the 200-sat single-item price. Retry with the same inputs plus `payment: { macaroon, preimage }`, or `payment: { macaroon }` after Checkout. Successful drafts include `publishReadyDrafts` shaped for `bfire_create_listing`.
- `bfire_start_trade` — dry-run `trade.offer` plan only. Live offers are disabled.
- `bfire_v03_start_trade` — dry-run v0.3 offer only. Builds and validates the offer with `src/protocol/v03`, reads the pinned operator for `exitDelay`, and returns the kind `3402` rumor plus gift-wrap metadata that would be sent. Requires a buyer Arkade `payout`. Never publishes a v0.3 trade message, signs a lock, or sends funds.
- `bfire_v03_validate_offer` — dry-run validation of a v0.3 offer body or rumor. Optional seller party data builds the agreement hash. Never publishes, signs a lock, or sends funds.
- `bfire_send_message` (aliases `bfire_send_chat`, `bfire_update_delivery`) — dry-run previews only.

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
