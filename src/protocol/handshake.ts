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
  action: 'close' | 'partial' | 'rollover'
  outputs: Array<{ role: string; sats: number; destination: string }>
  unsignedSettleArkTx: unknown
  partialSig: string
}

export type HandshakePayload = TradePropose | TradeFundInit | TradeFulfill | TradeSettle

export function isHandshake(value: unknown): value is HandshakePayload {
  if (!value || typeof value !== 'object') return false
  const v = value as { bf?: string; type?: string }
  return v.bf === PROTOCOL_VERSION && typeof v.type === 'string' && v.type.startsWith('trade.')
}
