import { createSeal } from 'nostr-tools/nip59'
import { encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getEventHash } from 'nostr-tools/pure'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTradeRumor, openTradeWrap, wrapTradeRumor, type Rumor } from '../../src/protocol/v1/transport'
import { NOW, makeWorld, type World } from './world'

let w: World
let rumor: Rumor
const DAY = 86_400
beforeAll(async () => {
  w = await makeWorld()
  rumor = createTradeRumor({ secret: w.buyer.tradeSecret, recipient: w.seller.tradeKey, createdAt: NOW, type: 'offer', body: { price: 1 } })
})
afterAll(() => w.client.dispose())
const wrap = (r = rumor, secret = w.buyer.tradeSecret) => wrapTradeRumor({ rumor: r, secret, recipient: w.seller.tradeKey, keepUntil: NOW, now: NOW })
const open = (event: Parameters<typeof openTradeWrap>[0]) => openTradeWrap(event, w.seller.tradeSecret, w.seller.tradeKey)
const altered = (over: Partial<Rumor>) => { const r = { ...rumor, ...over }; return { ...r, id: getEventHash(r) } }

describe('transport', () => {
  it('delivers a message, and a repeat has the same id', () => {
    const [a, b] = [wrap(), wrap()]
    expect(open(a)).toMatchObject({ id: rumor.id, author: w.buyer.tradeKey, type: 'offer', trade: rumor.id, re: null })
    expect(open(b)!.id).toBe(rumor.id)
    expect(a.id).not.toBe(b.id)
    expect(a.pubkey).not.toBe(b.pubkey)
  })
  it('shows relays only the recipient and a blurred expiry', () => {
    const times = new Set<number>()
    for (let i = 0; i < 40; i++) {
      const event = wrap()
      expect(event.tags.map((tag) => tag[0])).toEqual(['p', 'expiration'])
      const expiration = Number(event.tags[1]![1])
      expect(expiration).toBeGreaterThanOrEqual(NOW + 14 * DAY)
      expect(expiration).toBeLessThan(NOW + 21 * DAY)
      expect(event.created_at).toBeLessThanOrEqual(NOW)
      times.add(expiration)
    }
    expect(times.size).toBeGreaterThan(30)
  })
  it('refuses a forged author, a false id, another kind and another recipient', () => {
    expect(open(wrap(altered({ pubkey: w.stranger.tradeKey })))).toBeNull()
    expect(open(wrap({ ...rumor, id: 'ab'.repeat(32) }))).toBeNull()
    expect(open(wrap(altered({ kind: 14 })))).toBeNull()
    expect(open(wrap(altered({ tags: [['p', w.stranger.tradeKey]] })))).toBeNull()
    expect(open(wrap(altered({ tags: [['p', w.seller.tradeKey], ['p', w.stranger.tradeKey]] })))).toBeNull()
    expect(openTradeWrap(wrap(), w.stranger.tradeSecret, w.stranger.tradeKey)).toBeNull()
  })
  it('refuses a seal with a bad signature', () => {
    const seal = createSeal(rumor as never, w.buyer.tradeSecret, w.seller.tradeKey)
    const key = generateSecretKey()
    const content = encrypt(JSON.stringify({ ...seal, sig: '00'.repeat(64) }), getConversationKey(key, w.seller.tradeKey))
    expect(open(finalizeEvent({ kind: 1059, created_at: NOW, tags: [['p', w.seller.tradeKey]], content }, key))).toBeNull()
  })
  it('refuses content that is not a v1 message', () => {
    for (const content of ['hello', '[]', '{"bf":"0.2","type":"trade.offer","body":{}}', '{"bf":"1","type":"offer"}', '{"bf":"1","type":"accept","body":{}}', '{"bf":"1","type":"offer","trade":"x","body":{}}']) {
      expect(open(wrap(altered({ content }))), content).toBeNull()
    }
  })
  it('fits the largest message in both encryption layers and refuses a larger one', () => {
    const make = (n: number) => createTradeRumor({ secret: w.buyer.tradeSecret, recipient: w.seller.tradeKey, createdAt: NOW, type: 'offer', body: { x: 'a'.repeat(n) } })
    const overhead = JSON.stringify(make(1)).length - 1
    const largest = make(40_960 - overhead)
    expect(open(wrap(largest))!.id).toBe(largest.id)
    expect(() => make(40_961 - overhead)).toThrow('too large')
  })
})
