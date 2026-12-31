import { z } from 'zod'

export const dryRunSchema = z.boolean().optional().describe('Defaults to true. Live trade, message, escrow, and settlement execution is disabled in v1.')

export const searchListingsSchema = {
  query: z.string().optional().describe('Case-insensitive text filter over title, summary, description, and location.'),
  max_sats: z.number().int().positive().optional(),
  fulfillment: z.enum(['shipping', 'meetup', 'both', 'digital', 'all']).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  radius_km: z.number().positive().optional(),
  near: z.string().optional().describe('Optional place label. Lat/lng/radius_km do the actual filter.'),
  limit: z.number().int().min(1).max(80).optional(),
}

export const getListingSchema = {
  naddr: z.string().optional(),
  d: z.string().optional(),
  id: z.string().optional(),
}

export const getTradeSchema = {
  tradeId: z.string().min(1),
}

export const createListingSchema = {
  title: z.string().min(1),
  summary: z.string().optional(),
  description: z.string().optional(),
  priceSats: z.number().int().positive(),
  fulfillment: z.enum(['shipping', 'meetup', 'both', 'digital']).optional(),
  lud16: z.string().optional(),
  forfeit: z.string().optional(),
  location: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  images: z.array(z.string()).max(20).optional().describe('HTTPS Blossom image URLs.'),
  shippingRegion: z.enum(['worldwide', 'us', 'eu', 'custom']).optional(),
  radiusKm: z.number().positive().optional(),
  expirationHours: z.number().int().positive().optional(),
  restock: z
    .boolean()
    .optional()
    .describe('When true, the listing stays published after offers and locked trades so more buyers can trade.'),
  dry_run: dryRunSchema,
}

export const startTradeSchema = {
  naddr: z.string().min(1),
  method: z.enum(['meetup', 'pickup', 'delivery']).optional(),
  shippingZone: z
    .string()
    .max(120)
    .optional()
    .describe('Optional coarse delivery destination such as ZIP, city, state, or country. Forwarded only when method is delivery. Never a street address.'),
  lud16: z.string().optional(),
  dry_run: dryRunSchema,
}

export const sendMessageSchema = {
  tradeId: z.string().min(1),
  text: z.string().optional(),
  kind: z.enum(['chat', 'shipping', 'meetup', 'what3words', 'proof', 'delivery']).optional(),
  mode: z.enum(['ship', 'meetup']).optional(),
  details: z.string().optional(),
  tracking: z.string().optional(),
  what3words: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  dry_run: dryRunSchema,
}

export const sendChatSchema = {
  tradeId: z.string().min(1),
  text: z.string().min(1),
  dry_run: dryRunSchema,
}

export const updateDeliverySchema = {
  tradeId: z.string().min(1),
  mode: z.enum(['ship', 'meetup']),
  details: z.string().min(1),
  lat: z.number().optional(),
  lng: z.number().optional(),
  dry_run: dryRunSchema,
}

export const planEscrowSchema = {
  tradeId: z.string().optional(),
  naddr: z.string().optional(),
  role: z.enum(['buyer', 'seller']).optional(),
  timeoutAt: z.number().int().positive().optional(),
  coinExpiresAt: z.number().int().positive().optional(),
  dry_run: dryRunSchema,
  confirmSpend: z.boolean().optional(),
}

export const planSettlementSchema = {
  tradeId: z.string().optional(),
  naddr: z.string().optional(),
  action: z.enum(['release', 'discount', 'cancel']).optional(),
  discount_pct: z.number().positive().optional(),
  delta: z.number().int().positive().optional(),
  buyerSats: z.number().int().nonnegative().optional(),
  sellerSats: z.number().int().nonnegative().optional(),
  dry_run: dryRunSchema,
  confirmSpend: z.boolean().optional(),
}

export const snapImageMimeSchema = z.enum(['image/jpeg', 'image/png', 'image/webp'])

export const snapImageInputSchema = z.union([
  z
    .object({
      path: z.string().min(1).describe('Local JPEG, PNG, or WebP file path.'),
    })
    .strict(),
  z
    .object({
      mime: snapImageMimeSchema,
      dataBase64: z
        .string()
        .min(1)
        .describe('Raw base64 image bytes with no data: URL prefix.'),
    })
    .strict(),
])

export const v03StartTradeSchema = {
  naddr: z.string().min(1),
  payout: z.string().min(1).describe('Buyer Arkade payout address for this trade. Must match the listing operator.'),
  price: z.number().int().positive().optional().describe('Offer price in sats. Defaults to the listing sat price.'),
  contract: z.string().optional().describe('Contract profile id. Defaults to the listing first choice.'),
  buyerDeposit: z.number().int().positive().optional(),
  sellerDeposit: z.number().int().positive().optional(),
  deadline: z.number().int().positive().optional().describe('Unix seconds. Defaults to now plus the listing window.'),
  expires: z.number().int().positive().optional().describe('Unix seconds. Must not be after the listing expiration.'),
  relays: z.array(z.string()).min(1).max(3).optional().describe('Buyer relays for trade messages. Defaults to the listing relays.'),
  ext: z.record(z.string(), z.unknown()).optional(),
  dry_run: dryRunSchema,
}

export const v03ValidateOfferSchema = {
  body: z.record(z.string(), z.unknown()).optional().describe('Offer body to validate.'),
  rumor: z
    .object({
      id: z.string(),
      pubkey: z.string(),
      created_at: z.number(),
      kind: z.number(),
      tags: z.array(z.array(z.string())),
      content: z.string(),
    })
    .optional()
    .describe('Unsigned kind 3402 offer rumor.'),
  naddr: z.string().optional().describe('When set, check the offer against this listing.'),
  seller: z
    .object({
      key: z.string(),
      contract: z.object({ key: z.string(), payout: z.string() }),
    })
    .optional()
    .describe('Optional seller party data. When set, the tool also builds and checks the agreement.'),
  dry_run: dryRunSchema,
}

export const snapToListSchema = {
  images: z
    .array(snapImageInputSchema)
    .min(1)
    .max(5)
    .describe('1–5 product photos as local file paths or raw base64 payloads.'),
  mode: z.enum(['single', 'multi']).optional().describe('Defaults to single.'),
  pricing: z.enum(['quick', 'market']).optional().describe('Defaults to market.'),
  zipPrefix: z
    .string()
    .regex(/^[0-9]{3}$/)
    .optional()
    .describe('Optional 3-digit US ZIP prefix for shipping comps.'),
  serviceUrl: z
    .string()
    .min(1)
    .optional()
    .describe('Optional Snap-to-List HTTPS URL override. http://localhost and http://127.0.0.1 are allowed for local tests.'),
  payment: z
    .object({
      macaroon: z.string().min(1),
      preimage: z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/)
        .optional()
        .describe('64-character hex Lightning payment preimage. Omit after Amboss Checkout.'),
    })
    .strict()
    .optional()
    .describe('L402 payment proof for the paid retry. Never auto-spent by this tool.'),
}
