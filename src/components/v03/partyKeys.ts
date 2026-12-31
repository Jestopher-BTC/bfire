import { messageOf } from '../../state/v03/outbox'
import type { TradeRecord } from '../../state/v03/record'
import type { Trade } from '../../protocol/v03/trade'

/** Trade keys of both parties. The seller key is the offer recipient. */
export function partyKeys(record: TradeRecord, trade: Trade): { buyer: string; seller: string } {
  const buyer = trade.offer.buyer.key
  if (record.role === 'buyer') return { buyer, seller: record.peer }
  const offer = [...record.received, ...record.sent.map(messageOf)].find((item) => item.type === 'offer')
  return { buyer, seller: offer?.recipient ?? record.peer }
}
