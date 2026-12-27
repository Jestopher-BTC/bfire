import { z } from 'zod'

export const dryRunSchema = z.boolean().optional().describe('Defaults to true. Live publish or persist only when false.')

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
  images: z.array(z.string()).optional().describe('HTTPS Blossom image URLs.'),
  shippingRegion: z.enum(['worldwide', 'us', 'eu', 'custom']).optional(),
  radiusKm: z.number().positive().optional(),
  expirationHours: z.number().int().positive().optional(),
  dry_run: dryRunSchema,
  human_approved: z.boolean().optional(),
}

export const startTradeSchema = {
  naddr: z.string().min(1),
  method: z.enum(['meetup', 'pickup', 'delivery']).optional(),
  lud16: z.string().optional(),
  dry_run: dryRunSchema,
  human_approved: z.boolean().optional(),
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
  human_approved: z.boolean().optional(),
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
  human_approved: z.boolean().optional(),
}
