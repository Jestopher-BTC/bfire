import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PROTOCOL_VERSION, RECEIPT_KIND, REVIEW_KIND } from '../../src/protocol/constants'
import { TRADE_EVENT_TYPES, validateTradeEnvelope } from '../../src/protocol/tradeEnvelope'
import { TRADE_CHAT_MAX_LEN, TRADE_DELIVERY_MAX_LEN } from '../../src/protocol/tradeReducer'
import { unsignedReceiptEvent, unsignedReviewEvent } from '../../src/protocol/reputation'
import { applyLocalAction } from '../../src/protocol/tradeRuntime'
import type { StoredTrade } from '../../src/types'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const fixture = JSON.parse(readFileSync(join(root, 'src/protocol/fixtures/pre-upgrade-v1-trade.json'), 'utf8')) as {
  snapshots: { locked: StoredTrade }
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'v03' ? [] : walk(path)
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : []
  })
}

describe('package 2 leaves v0.2 behavior unchanged', () => {
  it('keeps the live protocol version, message types and receipt kinds', () => {
    expect(PROTOCOL_VERSION).toBe('0.2')
    expect(RECEIPT_KIND).toBe(30403)
    expect(REVIEW_KIND).toBe(30404)
    expect(TRADE_EVENT_TYPES).toEqual(expect.arrayContaining(['trade.chat', 'trade.delivery_info', 'trade.fulfill']))
    expect(TRADE_CHAT_MAX_LEN).toBe(2000)
    expect(TRADE_DELIVERY_MAX_LEN).toBe(2000)
    expect(unsignedReceiptEvent({
      tradeId: 'trade', termsHash: 'ab'.repeat(32), authorPubkey: '11'.repeat(32),
      counterpartyPubkey: '22'.repeat(32), role: 'buyer', outcome: 'closed', createdAt: 1,
    }).kind).toBe(30403)
    expect(unsignedReviewEvent({
      tradeId: 'trade', termsHash: 'ab'.repeat(32), authorPubkey: '11'.repeat(32),
      targetPubkey: '22'.repeat(32), rating: 'positive', content: 'ok', createdAt: 1,
    }).kind).toBe(30404)
  })

  it('still accepts a v0.2 chat envelope and applies chat on a locked trade', () => {
    const locked = fixture.snapshots.locked
    const envelope = {
      bf: '0.2', type: 'trade.chat', tradeId: locked.trade.tradeId || locked.id, seq: 99, lamport: 99,
      prev: null, ackSeq: 0, termsHash: locked.trade.termsHash, body: { text: 'still v0.2', msgId: 'msg_keep' },
    }
    expect(validateTradeEnvelope(envelope).ok).toBe(true)
    const next = applyLocalAction(locked, null, locked.userRole ?? 'buyer', 'trade.chat', { text: 'still v0.2', msgId: 'msg_keep' }).stored
    expect(next.trade.chat?.some((item) => item.text === 'still v0.2')).toBe(true)
    expect(next.trade.stage).toBe(locked.trade.stage)
    expect(next.trade.termsHash).toBe(locked.trade.termsHash)
  })

  it('does not import the new extension modules from the live app', () => {
    const live = [
      ...walk(join(root, 'src/protocol')),
      ...walk(join(root, 'src/components')),
      ...walk(join(root, 'src/pages')),
      ...walk(join(root, 'src/nostr')),
      ...walk(join(root, 'src/lib')),
      join(root, 'src/protocol/v03/agreement.ts'),
      join(root, 'src/protocol/v03/trade.ts'),
      join(root, 'src/protocol/v03/transport.ts'),
      join(root, 'src/protocol/v03/listing.ts'),
    ]
    const banned = /protocol\/v03\/(chat|delivery|reputation|ext)/
    for (const file of live) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(banned)
    }
  })
})
