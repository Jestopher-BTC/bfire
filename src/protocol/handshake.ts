import { PROTOCOL_VERSION } from './constants'
import type { HandoffMode } from '../types'

export interface TradePropose {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.propose'
  d: string
  tradeId: string
  buyerArkPk: string
  buyerVtxoOutpoints: string[]
  buyerChangeAddr: string
  buyerLud16: string
}

export interface TradeFundInit {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.fund_init'
  tradeId: string
  sellerArkPk: string
  escrowAddr: string
  timeoutAt: number
  forfeitScript: string
  unsignedFundingArkTx: unknown
  sellerFundingSig: string
}

export interface TradeFulfill {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.fulfill'
  tradeId: string
  handoff: { mode: HandoffMode; details: string }
}

export interface TradeSettle {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.settle'
  tradeId: string
  action: 'close' | 'partial' | 'rollover' | 'cancel'
  outputs: Array<{ role: string; sats: number; destination: string }>
  unsignedSettleArkTx: unknown
  partialSig: string
}

export interface TradeCancelRequest {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.cancel_request'
  tradeId: string
  note: string
}

export interface TradeCancelWithdraw {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.cancel_withdraw'
  tradeId: string
}

export interface TradeCancelDecline {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.cancel_decline'
  tradeId: string
}

export interface TradePartialRequest {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.partial_request'
  tradeId: string
  delta: number
  note: string
}

export interface TradePartialWithdraw {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.partial_withdraw'
  tradeId: string
}

export interface TradePartialDecline {
  bf: typeof PROTOCOL_VERSION
  type: 'trade.partial_decline'
  tradeId: string
}

export type HandshakePayload =
  | TradePropose
  | TradeFundInit
  | TradeFulfill
  | TradeSettle
  | TradeCancelRequest
  | TradeCancelWithdraw
  | TradeCancelDecline
  | TradePartialRequest
  | TradePartialWithdraw
  | TradePartialDecline

export function isHandshake(value: unknown): value is HandshakePayload {
  if (!value || typeof value !== 'object') return false
  const v = value as { bf?: string; type?: string }
  return v.bf === PROTOCOL_VERSION && typeof v.type === 'string' && v.type.startsWith('trade.')
}
