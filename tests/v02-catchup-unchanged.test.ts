import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import type { Event as NostrEvent, Filter } from 'nostr-tools'
import { bytesToHex } from '../src/lib/bytes'
import { wrapTradePayloadWithSecret, unwrapTradePayloadWithSecret } from '../src/nostr/messages'
import { PROTOCOL_VERSION } from '../src/protocol/constants'
import type { Session } from '../src/types'
import type { TradeEnvelope } from '../src/protocol/tradeEnvelope'

const queryEvents = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    queryEvents: (...args: unknown[]) => queryEvents(...args),
  }
})

function sessionFor(): Session {
  const trade = generateSecretKey()
  return {
    method: 'local',
    pubkey: getPublicKey(generateSecretKey()),
    npub: 'npub1test',
    lud16: 'seller@strike.me',
    arkSecretHex: bytesToHex(generateSecretKey()),
    arkPubkey: getPublicKey(generateSecretKey()),
    tradeSecretHex: bytesToHex(trade),
    tradePubkey: getPublicKey(trade),
    vaultUnlocked: true,
  }
}

beforeEach(() => {
  queryEvents.mockReset()
  queryEvents.mockImplementation(async () => [])
})

describe('v0.2 trade catch-up stays the same', () => {
  it('still queries kind 1059 by the v0.2 trade key with no since cursor', async () => {
    const { fetchTradeWraps, tradeWrapFilter, subscribeTradeWraps } = await import('../src/nostr/tradeSync')
    const session = sessionFor()
    const filter = tradeWrapFilter(session.tradePubkey!)
    expect(filter).toEqual({ kinds: [1059], '#p': [session.tradePubkey], limit: 500 })
    expect(filter).not.toHaveProperty('since')

    const wrap: NostrEvent = {
      id: 'aa'.repeat(32),
      pubkey: 'bb'.repeat(32),
      created_at: 1_800_000_000 - 2 * 86_400,
      kind: 1059,
      tags: [['p', session.tradePubkey!]],
      content: 'cipher',
      sig: 'cc'.repeat(64),
    }
    queryEvents.mockImplementation(async (seen: Filter, _timeout: number, relays: string[]) => {
      expect(seen['#p']).toEqual([session.tradePubkey])
      expect(seen.since).toBeUndefined()
      expect(relays).toEqual(['wss://relay.primal.net'])
      return [wrap]
    })

    const found = await fetchTradeWraps(session, ['wss://relay.primal.net'], 50, undefined, { nowSec: 1_800_000_000 })
    expect(found.map((event) => event.id)).toEqual([wrap.id])
    expect(typeof subscribeTradeWraps).toBe('function')
  })

  it('still wraps and unwraps a v0.2 envelope with the same rumor tags', () => {
    const sender = generateSecretKey()
    const recipient = generateSecretKey()
    const payload: TradeEnvelope = {
      bf: PROTOCOL_VERSION,
      type: 'trade.offer',
      tradeId: 'trade_v02',
      seq: 1,
      lamport: 1,
      prev: null,
      ackSeq: 0,
      termsHash: 'ab'.repeat(32),
      body: { listingId: 'listing' },
    }
    const wrap = wrapTradePayloadWithSecret(bytesToHex(sender), getPublicKey(recipient), payload, 1_800_000_000)
    expect(wrap.kind).toBe(1059)
    expect(wrap.tags.some((tag) => tag[0] === 'p' && tag[1] === getPublicKey(recipient))).toBe(true)
    const opened = unwrapTradePayloadWithSecret(wrap, bytesToHex(recipient))
    expect(opened.payload).toMatchObject({ type: 'trade.offer', tradeId: 'trade_v02', seq: 1 })
    expect(opened.rumor.kind).toBe(14)
    expect(opened.rumor.tags).toEqual([['p', getPublicKey(recipient)]])
  })
})
