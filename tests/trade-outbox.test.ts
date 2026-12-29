/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  deliveryLabel,
  latestTradeDelivery,
  markTradeDeliveryResult,
  markTradeDeliverySending,
  tradeDeliveriesFor,
  tradeNeedsDeliveryRetry,
} from '../src/protocol/tradeOutbox'
import { createTradeSyncPolicy } from '../src/protocol/tradeSyncPolicy'

describe('trade delivery outbox', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('labels sending, delivered, and failed publishes', () => {
    const sending = markTradeDeliverySending({
      rumorId: 'rumor-1',
      tradeId: 'trade_1',
      type: 'trade.split_propose',
      seq: 9,
    })
    expect(deliveryLabel(sending)).toBe('Sending…')
    const delivered = markTradeDeliveryResult('rumor-1', { okCount: 3, relayCount: 5 })
    expect(deliveryLabel(delivered)).toBe('Delivered to 3 relays')
    markTradeDeliverySending({
      rumorId: 'rumor-2',
      tradeId: 'trade_1',
      type: 'trade.split_propose',
      seq: 10,
    })
    const failed = markTradeDeliveryResult('rumor-2', { okCount: 0, relayCount: 5 })
    expect(deliveryLabel(failed)).toBe('Not delivered, retry')
    expect(latestTradeDelivery('trade_1')?.rumorId).toBe('rumor-2')
    expect(tradeDeliveriesFor('trade_1').map((record) => record.rumorId)).toEqual(['rumor-1', 'rumor-2'])
    expect(tradeNeedsDeliveryRetry('trade_1')).toBe(true)
  })

  it('keeps an undelivered rumor eligible to send again', () => {
    const policy = createTradeSyncPolicy(() => 1_000)
    expect(policy.beginSend('rumor-miss', false)).toBe(true)
    policy.endSend('rumor-miss')
    policy.markPublished('rumor-miss')
    expect(policy.shouldSend('rumor-miss')).toBe(false)
    expect(policy.beginSend('rumor-miss', false)).toBe(true)
  })
})
