import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import {
  handleCreateListing,
  handleGetListing,
  handleGetPolicy,
  handleGetTrade,
  handleListTrades,
  handlePlanEscrow,
  handlePlanSettlement,
  handleSearchListings,
  handleSendMessage,
  handleSnapToList,
  handleStartTrade,
  type ToolResult,
} from './handlers'
import { handleV03StartTrade, handleV03ValidateOffer } from './v03Offers'
import type { Runtime } from './runtime'
import {
  createListingSchema,
  getListingSchema,
  getTradeSchema,
  planEscrowSchema,
  planSettlementSchema,
  searchListingsSchema,
  sendChatSchema,
  sendMessageSchema,
  snapToListSchema,
  startTradeSchema,
  updateDeliverySchema,
  v03StartTradeSchema,
  v03ValidateOfferSchema,
} from './schemas'

export const TOOL_NAMES = [
  'bfire_search_listings',
  'bfire_list_listings',
  'bfire_get_listing',
  'bfire_list_trades',
  'bfire_get_trade',
  'bfire_get_policy',
  'bfire_create_listing',
  'snap_to_list',
  'bfire_start_trade',
  'bfire_send_message',
  'bfire_send_chat',
  'bfire_update_delivery',
  'bfire_plan_escrow',
  'bfire_fund_escrow',
  'bfire_lock_escrow',
  'bfire_plan_settlement',
  'bfire_negotiate_discount',
  'bfire_confirm_release',
  'bfire_mutual_cancel',
  'bfire_v03_start_trade',
  'bfire_v03_validate_offer',
] as const

function asContent(result: ToolResult) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
    isError: result.ok === false,
  }
}

export function createBfireMcpServer(runtime: Runtime): McpServer {
  const server = new McpServer({
    name: 'bfire-mcp',
    version: '0.1.0',
  })

  const search = async (args: Parameters<typeof handleSearchListings>[1]) => asContent(await handleSearchListings(runtime, args))
  server.registerTool(
    'bfire_search_listings',
    {
      description: 'Query live Nostr relays for kind 30402 NIP-99 BFire listings.',
      inputSchema: searchListingsSchema,
    },
    search,
  )
  server.registerTool(
    'bfire_list_listings',
    {
      description: 'Alias of bfire_search_listings. Read-only relay query of kind 30402 listings.',
      inputSchema: searchListingsSchema,
    },
    search,
  )
  server.registerTool(
    'bfire_get_listing',
    {
      description: 'Fetch one listing by naddr, d-tag, or share id.',
      inputSchema: getListingSchema,
    },
    async (args) => asContent(await handleGetListing(runtime, args)),
  )
  server.registerTool(
    'bfire_list_trades',
    { description: 'Inspect locally tracked trades, stages, timers, payoff math, and messages.' },
    async () => asContent(await handleListTrades(runtime)),
  )
  server.registerTool(
    'bfire_get_trade',
    {
      description: 'Inspect one local trade, including countdown timers and vertical deposit/payout math.',
      inputSchema: getTradeSchema,
    },
    async (args) => asContent(await handleGetTrade(runtime, args)),
  )
  server.registerTool(
    'bfire_get_policy',
    { description: 'Inspect agent spend caps, approval thresholds, default forfeit address, and payout Lightning Address.' },
    async () => asContent(await handleGetPolicy(runtime)),
  )
  server.registerTool(
    'bfire_create_listing',
    {
      description:
        'Build and validate a kind 30402 BFire listing, including the required tp trade-key tag. dry_run defaults to true and returns an unsigned event preview.',
      inputSchema: createListingSchema,
    },
    async (args) => asContent(await handleCreateListing(runtime, args)),
  )
  server.registerTool(
    'snap_to_list',
    {
      description:
        'Turn 1–5 local product photos into listing drafts via the live Snap-to-List L402 service. Returns a payment_required challenge on HTTP 402 and never auto-spends from an Arkade wallet. Paid retries send L402 macaroon:preimage, or L402 macaroon after Amboss Checkout. publishReadyDrafts match bfire_create_listing fields.',
      inputSchema: snapToListSchema,
    },
    async (args) => asContent(await handleSnapToList(runtime, args)),
  )
  server.registerTool(
    'bfire_start_trade',
    {
      description:
        'Validate a listing against policy, generate an ephemeral trade keypair, and plan a trade.offer. Optional shippingZone is forwarded only for delivery. dry_run defaults to true. Live offers are disabled in v1.',
      inputSchema: startTradeSchema,
    },
    async (args) => asContent(await handleStartTrade(runtime, args)),
  )
  server.registerTool(
    'bfire_send_message',
    {
      description:
        'Preview trade chat, shipping tracking, meetup, what3words, or proof messages. dry_run defaults to true. Live sends are disabled in v1.',
      inputSchema: sendMessageSchema,
    },
    async (args) => asContent(await handleSendMessage(runtime, args)),
  )
  server.registerTool(
    'bfire_send_chat',
    {
      description: 'Alias of bfire_send_message for trade.chat. Text max 2000 characters.',
      inputSchema: sendChatSchema,
    },
    async (args) => asContent(await handleSendMessage(runtime, { ...args, kind: 'chat' })),
  )
  server.registerTool(
    'bfire_update_delivery',
    {
      description: 'Alias of bfire_send_message for trade.delivery_info. Buyer only after lock in the live app.',
      inputSchema: updateDeliverySchema,
    },
    async (args) => asContent(await handleSendMessage(runtime, { ...args, kind: 'delivery' })),
  )

  const planEscrow = async (args: Parameters<typeof handlePlanEscrow>[1]) => asContent(await handlePlanEscrow(runtime, args))
  server.registerTool(
    'bfire_plan_escrow',
    {
      description:
        'Compute 2-of-2 MAD VTXO deposit math, solver limits, coin-life checks, forfeit beneficiary, and policy approval. dry_run defaults to true.',
      inputSchema: planEscrowSchema,
    },
    planEscrow,
  )
  server.registerTool(
    'bfire_fund_escrow',
    {
      description: 'Alias of bfire_plan_escrow. v1 never moves sats; live funding is disabled.',
      inputSchema: planEscrowSchema,
    },
    planEscrow,
  )
  server.registerTool(
    'bfire_lock_escrow',
    {
      description: 'Docs alias for escrow planning. Live trade.fund_psbt / trade.fund_finalize is disabled in bfire-mcp v1.',
      inputSchema: planEscrowSchema,
    },
    planEscrow,
  )

  const planSettlement = async (args: Parameters<typeof handlePlanSettlement>[1]) =>
    asContent(await handlePlanSettlement(runtime, args))
  server.registerTool(
    'bfire_plan_settlement',
    {
      description:
        'Compute cooperative release, two-way partial refund, or mutual cancel splits with src/protocol/payoff.ts. dry_run defaults to true.',
      inputSchema: planSettlementSchema,
    },
    planSettlement,
  )
  server.registerTool(
    'bfire_negotiate_discount',
    {
      description: 'Plan a two-way partial refund. Checks max_auto_discount_pct.',
      inputSchema: planSettlementSchema,
    },
    async (args) => asContent(await handlePlanSettlement(runtime, { ...args, action: args.action ?? 'discount' })),
  )
  server.registerTool(
    'bfire_confirm_release',
    {
      description: 'Plan a cooperative happy-path release. Live settlement is disabled in v1.',
      inputSchema: planSettlementSchema,
    },
    async (args) => asContent(await handlePlanSettlement(runtime, { ...args, action: 'release' })),
  )
  server.registerTool(
    'bfire_mutual_cancel',
    {
      description: 'Plan a mutual cancel refund. Live settlement is disabled in v1.',
      inputSchema: planSettlementSchema,
    },
    async (args) => asContent(await handlePlanSettlement(runtime, { ...args, action: 'cancel' })),
  )

  server.registerTool(
    'bfire_v03_start_trade',
    {
      description:
        'Build and validate a v0.3 offer with src/protocol/v03 and show the kind 3402 rumor that would be sent. dry_run defaults to true. This tool never publishes a v0.3 trade message, signs a lock, or sends funds.',
      inputSchema: v03StartTradeSchema,
    },
    async (args) => asContent(await handleV03StartTrade(runtime, args)),
  )
  server.registerTool(
    'bfire_v03_validate_offer',
    {
      description:
        'Validate a v0.3 offer body or rumor with parseOfferBody. Optional seller party data builds the agreement. dry_run defaults to true. Never publishes, signs a lock, or sends funds.',
      inputSchema: v03ValidateOfferSchema,
    },
    async (args) => asContent(await handleV03ValidateOffer(runtime, args)),
  )

  return server
}
