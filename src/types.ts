import type { Event as NostrEvent } from 'nostr-tools'

export type Theme = 'dark' | 'light'
export type AuthMethod = 'ephemeral' | 'local' | 'nip07' | 'nip46'
export type ListingStatus = 'active' | 'pending' | 'sold'
export type HandoffMode = 'meetup' | 'ship'
export type FulfillmentKind = 'shipping' | 'meetup' | 'both' | 'digital'
export type ListingMarket = 'goods' | 'btc'
export type BtcSide = 'buy' | 'sell'
export type PaymentRail = 'zelle' | 'cashapp' | 'venmo' | 'ach' | 'sepa' | 'cash'
export type ShippingRegion = 'worldwide' | 'us' | 'eu' | 'custom'
export type PracticeScenarioId =
  | 'reliable'
  | 'address-changer'
  | 'ghost'
  | 'last-minute'
  | 'refund-50'
  | 'gavin'
export type TradeStage =
  | 'idle'
  | 'offered'
  | 'accepted'
  | 'boarding'
  | 'boarded'
  | 'flake_swept'
  | 'proposed'
  | 'fund_init'
  | 'locked'
  | 'handoff'
  | 'closed'
  | 'partial'
  | 'rolled'
  | 'forfeit'
  | 'canceled'
  | 'declined'
  | 'withdrawn'

export type Role = 'buyer' | 'seller'

export interface Listing {
  id: string
  d: string
  pubkey: string
  title: string
  summary: string
  description: string
  priceSats: number
  geohash: string
  location: string
  status: ListingStatus
  arkServer: string
  bondRatio: number
  timeoutSec: number
  forfeit: string
  forfeitAddress?: string
  forfeitLabel?: string
  expiration: number
  image: string
  images: string[]
  category: string
  event: NostrEvent
  naddr: string
  sample: boolean
  tradePubkey?: string
  fulfillment?: FulfillmentKind
  shippingRegion?: ShippingRegion
  customRegion?: string
  radiusKm?: number
  approxLat?: number
  approxLng?: number
  scenarioId?: PracticeScenarioId
  scenarioBadge?: string
  reputationAttached?: boolean
  /** When true, the listing stays published after offers and locked trades so more buyers can trade. */
  restock?: boolean
  market?: ListingMarket
  btcSide?: BtcSide
  paymentRail?: PaymentRail
  premiumPct?: number
  fiatMinUsd?: number
  fiatMaxUsd?: number
}

export type VaultLock = 'none' | 'passphrase'

export interface Session {
  method: AuthMethod
  pubkey: string
  npub: string
  secretHex?: string
  lud16: string
  arkSecretHex: string
  arkPubkey: string
  bunkerUri?: string
  nip46ClientSecretHex?: string
  tradeSecretHex?: string
  tradePubkey?: string
  vaultLock?: VaultLock
  vaultUnlocked?: boolean
}

export interface HandshakeRecord {
  id: string
  type: string
  from: Role | 'system'
  to: Role | 'system'
  createdAt: number
  payload: unknown
  rumor?: unknown
  seal?: unknown
  wrap?: NostrEvent
  wrapForSender?: NostrEvent
}

export interface MadEscrowContract {
  address: string
  pkScript: string
  buyerPubkey: string
  sellerPubkey: string
  serverPubkey: string
  timeoutAt: number
  exitDelay: { type: 'seconds' | 'blocks'; value: string }
  forfeitDestination: string
  forfeitScript: string
  outputPin: {
    rule: string
    outputIndex: number
    script: string
  }
  leaves: {
    settle: { script: string; keys: string[]; asm: string }
    forfeit: { script: string; keys: string[]; asm: string }
    unilateral: { script: string; keys: string[]; asm: string }
  }
  source: 'arkade-sdk' | 'fallback'
  notes: string[]
}

export interface Payoff {
  priceSats: number
  bondRatio: number
  sellerBond: number
  buyerBond: number
  buyerLock: number
  totalLocked: number
  happy: { seller: number; buyer: number }
  partial?: { delta: number; seller: number; buyer: number }
  cancel: { seller: number; buyer: number }
  forfeit: { donation: number; seller: number; buyer: number }
}

export interface CancelRequest {
  from: Role
  note: string
  createdAt: number
}

export interface PartialRefundRequest {
  from: Role
  delta: number
  note: string
  createdAt: number
}

export interface SplitRequest {
  from: Role
  buyerSats: number
  sellerSats: number
  createdAt: number
  /** Seller shipping amendment. Approval changes the later release split and does not settle. */
  amendRelease?: boolean
  note?: string
}

export interface AgreedReleaseSplit {
  buyerSats: number
  sellerSats: number
  extraSats: number
  note?: string
  proposedBy: Role
  agreedAt: number
}

export interface ProposalRejection {
  reason: string
  at: number
  notAccepted?: boolean
}

export interface IgnoredProposal {
  from: Role
  buyerSats: number
  sellerSats: number
  reason: string
  rumorId: string
}

export interface TradeEventRecord {
  rumorId: string
  authorTradePubkey: string
  createdAt: number
  envelope: {
    bf: string
    type: string
    tradeId: string
    seq: number
    lamport: number
    prev: string | null
    ackSeq: number
    termsHash: string
    body: Record<string, unknown>
  }
}

export interface TradeState {
  tradeId: string
  listing: Listing
  stage: TradeStage
  sandbox: boolean
  buyerLud16: string
  sellerLud16: string
  /** Optional profile display names shared in offer/accept. Chat prefers these over Lightning handles. */
  buyerDisplayName?: string
  sellerDisplayName?: string
  buyerArkPk: string
  sellerArkPk: string
  buyerBoarded: boolean
  sellerBoarded: boolean
  flakeDeadline: number | null
  timeoutAt: number | null
  handoffMode: HandoffMode
  handoffDetails: string
  deliveryMode?: HandoffMode
  deliveryDetails?: string
  deliveryReady?: boolean
  deliveryHistory?: DeliveryHistoryEntry[]
  partialDelta: number
  escrow: MadEscrowContract | null
  payoff: Payoff
  handshake: HandshakeRecord[]
  log: string[]
  invoices: { buyer?: string; seller?: string }
  payouts: { buyer?: string; seller?: string; donation?: string }
  clock: number
  clockAt?: number
  detailsReady?: boolean
  shipped?: boolean
  /** Private drop-off photos stored as data:image/(jpeg|png|webp) URLs. Never uploaded to Blossom. */
  handoffPhotos?: string[]
  chat?: TradeChatMessage[]
  cancelRequest?: CancelRequest | null
  partialRequest?: PartialRefundRequest | null
  splitRequest?: SplitRequest | null
  /** Buyer-approved shipping amendment used at the normal release. Funds stay locked until then. */
  agreedReleaseSplit?: AgreedReleaseSplit | null
  /** Shown to the proposer when the other app declined or could not accept the request. */
  proposalRejection?: ProposalRejection | null
  /** Last incoming proposal this device ignored, kept so a decline can be sent. */
  ignoredProposal?: IgnoredProposal | null
  /** Set when the other app tries to settle a payout this build will not co-sign. */
  peerNeedsUpdate?: string | null
  offerExpiresAt?: number | null
  lockDeadline?: number | null
  acceptedAt?: number | null
  buyerTradePubkey?: string
  sellerTradePubkey?: string
  termsHash?: string
  settleArkTxid?: string
  settlementAction?: 'close' | 'partial' | 'cancel' | 'forfeit'
  /** Unix seconds when this device recorded the operator-accepted settlement. */
  settledAt?: number | null
  offerMethod?: OfferMethod | null
  offerTerms?: OfferTerms | null
  /** Coarse delivery destination from the offer. Never a street address. */
  shippingZone?: string
  /** When the buyer said that a shipped item arrived. */
  receivedAt?: number | null
}

/** How the buyer wants to get the item. */
export type OfferMethod = 'meetup' | 'pickup' | 'delivery'

/** A price and deposit that the buyer proposes in place of the listing's own. */
export interface OfferTerms {
  itemSats: number
  /** Extra pay for delivery. */
  extraSats: number
  bondRatio: number
}

export interface TradeChatMessage {
  id: string
  msgId: string
  from: Role
  text: string
  createdAt: number
  seq: number
  lamport: number
}

export interface DeliveryHistoryEntry {
  id: string
  mode: HandoffMode
  details: string
  createdAt: number
  seq: number
  lat?: number
  lng?: number
  what3words?: string
}

/** Local-only result of confirming the escrow with the operator. Never sent to the other person. */
export interface EscrowCheck {
  fundingTxid: string
  status: 'verified' | 'pending' | 'rejected'
  reason?: string
}

export interface StoredTrade {
  id: string
  demo: boolean
  userRole: Role
  trade: TradeState
  updatedAt?: number
  actors: {
    buyerSecret: string
    sellerSecret: string
    buyerPubkey: string
    sellerPubkey: string
    buyerArkSecret: string
    sellerArkSecret: string
    buyerArkPk: string
    sellerArkPk: string
    buyerTradePubkey?: string
    sellerTradePubkey?: string
    buyerTradeSecret?: string
    sellerTradeSecret?: string
  }
  events?: TradeEventRecord[]
  bufferedEvents?: TradeEventRecord[]
  buyerTradePubkey?: string
  sellerTradePubkey?: string
  lastSentSeq?: number
  lastAckSeq?: number
  /** Highest local seq the peer has acknowledged via ackSeq on a peer message. */
  peerAckSeq?: number
  republishAttempts?: number
  lastRepublishAt?: number
  /** Scheduled unacked republishes since the last new local message. */
  unackedBackoffStep?: number
  /** When the current backoff wait started. Reset only by a new local message. */
  unackedBackoffAt?: number
  lamport?: number
  /** Wall-clock seconds when each author's skipped-seq hold was first seen. */
  skippedSeqAtByAuthor?: Record<string, number>
  /** Authors whose skipped seqs are recorded for late delivery but no longer held. */
  skippedSeqHoldReleasedByAuthor?: Record<string, boolean>
  escrowCheck?: EscrowCheck
  /** The offer named a listing this device has not loaded, so its terms are the buyer's claim. */
  termsFromPeer?: boolean
  settlement?: {
    action: 'close' | 'partial' | 'cancel' | 'forfeit'
    status: 'proposed' | 'submitted'
    arkTxid?: string
    proposal?: unknown
    complete?: unknown
  }
  forfeitArtifact?: {
    timeoutAt: number
    forfeitAddress: string
    destinationSats: number
    arkTxPsbt: string
    checkpointPsbts: string[]
  }
}

export interface TradeToast {
  tradeId: string
  title: string
  body: string
}
