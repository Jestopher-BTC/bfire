import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { describe, expect, it } from 'vitest'
import { parseOfferBody } from '../../src/protocol/v03/agreement'
import { CHAT_TEXT_MAX, CHAT_TEXT_TYPE, chatExtError, chatTextError, parseChatText, readChat } from '../../src/protocol/v03/chat'
import { readTrade } from '../../src/protocol/v03/trade'
import { createTradeRumor, openTradeWrap, wrapTradeRumor } from '../../src/protocol/v03/transport'
import type { TradeMessage } from '../../src/protocol/v03/types'
import { NOW, PROFILES, makeWorld } from './world'

const buyerSecret = generateSecretKey()
const sellerSecret = generateSecretKey()
const strangerSecret = generateSecretKey()
const buyer = getPublicKey(buyerSecret)
const seller = getPublicKey(sellerSecret)
const stranger = getPublicKey(strangerSecret)
const tradeId = 'aa'.repeat(32)

const parties = { buyer, seller, tradeId }

function msg(over: Partial<TradeMessage> & { body?: Record<string, unknown> } = {}): TradeMessage {
  return {
    id: over.id ?? '11'.repeat(32),
    author: over.author ?? buyer,
    recipient: over.recipient ?? seller,
    createdAt: over.createdAt ?? NOW,
    type: over.type ?? CHAT_TEXT_TYPE,
    trade: over.trade ?? tradeId,
    re: over.re === undefined ? tradeId : over.re,
    body: over.body ?? { text: 'Can you ship on Monday?' },
  }
}

describe('chat/1', () => {
  it('round-trips text through the encrypted trade wrap', () => {
    const rumor = createTradeRumor({
      secret: buyerSecret,
      recipient: seller,
      createdAt: NOW,
      type: CHAT_TEXT_TYPE,
      trade: tradeId,
      re: tradeId,
      body: { text: 'Can you ship on Monday?' },
    })
    const wrap = wrapTradeRumor({ rumor, secret: buyerSecret, recipient: seller, keepUntil: NOW, now: NOW })
    expect(JSON.stringify(wrap)).not.toContain('Can you ship on Monday?')
    expect(wrap.content).not.toContain('Can you ship on Monday?')
    const opened = openTradeWrap(wrap, sellerSecret, seller)
    expect(opened).toMatchObject({ type: CHAT_TEXT_TYPE, author: buyer, trade: tradeId, re: tradeId })
    expect(parseChatText(opened!, parties)).toMatchObject({ ok: true, value: { text: 'Can you ship on Monday?', from: 'buyer' } })
  })

  it('refuses a forged wrap, the wrong author and the wrong recipient', () => {
    const rumor = createTradeRumor({
      secret: buyerSecret, recipient: seller, createdAt: NOW, type: CHAT_TEXT_TYPE, trade: tradeId, re: tradeId, body: { text: 'hi' },
    })
    const wrap = wrapTradeRumor({ rumor, secret: buyerSecret, recipient: seller, keepUntil: NOW, now: NOW })
    expect(openTradeWrap(wrap, strangerSecret, stranger)).toBeNull()
    expect(parseChatText(msg({ author: stranger, recipient: seller }), parties).ok).toBe(false)
    expect(parseChatText(msg({ recipient: stranger }), parties).ok).toBe(false)
    expect(parseChatText(msg({ author: seller, recipient: buyer, body: { text: 'Yes.' } }), parties)).toMatchObject({
      ok: true, value: { from: 'seller' },
    })
  })

  it('rejects malformed, empty, oversized and unknown-field bodies', () => {
    expect(chatTextError({ text: 'ok' })).toBeNull()
    expect(chatTextError({ text: '   ' })).toBe('Chat message is empty')
    expect(chatTextError({ text: 'a'.repeat(CHAT_TEXT_MAX + 1) })).toBe('Chat message is too long')
    expect(chatTextError({ text: 'ok', photo: 'x' })).toContain('Unknown field')
    expect(chatTextError({ text: 'ok\u0000' })).toBe('Text is not valid')
    expect(chatTextError(['text'])).toBe('Chat message is not valid')
    expect(parseChatText(msg({ re: 'bb'.repeat(32) }), parties).ok).toBe(false)
    expect(parseChatText(msg({ type: 'chat/1/photo' }), parties).ok).toBe(false)
    expect(() =>
      createTradeRumor({
        secret: buyerSecret, recipient: seller, createdAt: NOW, type: CHAT_TEXT_TYPE, trade: tradeId, re: tradeId,
        body: { text: 'a'.repeat(40_960) },
      }),
    ).toThrow('too large')
  })

  it('orders by time then id, ignores repeats, and does not depend on arrival', () => {
    const a = msg({ id: '22'.repeat(32), createdAt: NOW + 2, body: { text: 'second' } })
    const b = msg({ id: '11'.repeat(32), createdAt: NOW + 1, body: { text: 'first' } })
    const repeat = { ...a }
    const strangerLine = msg({ id: '33'.repeat(32), author: stranger, recipient: seller, body: { text: 'spy' } })
    const one = readChat({ tradeId, messages: [a, b, repeat, strangerLine], buyer, seller })
    const two = readChat({ tradeId, messages: [strangerLine, repeat, b, a], buyer, seller })
    expect(one.map((line) => line.text)).toEqual(['first', 'second'])
    expect(two).toEqual(one)
  })

  it('does not change trade state, and empty chat terms are valid', async () => {
    const w = await makeWorld()
    const offer: TradeMessage = {
      id: 'cc'.repeat(32), author: w.buyer.tradeKey, recipient: w.seller.tradeKey, createdAt: NOW,
      type: 'offer', trade: 'cc'.repeat(32), re: null, body: w.offerBody() as never,
    }
    const chat: TradeMessage = {
      id: 'dd'.repeat(32), author: w.buyer.tradeKey, recipient: w.seller.tradeKey, createdAt: NOW + 1,
      type: CHAT_TEXT_TYPE, trade: offer.id, re: offer.id, body: { text: 'hello' },
    }
    const before = readTrade({ tradeId: offer.id, messages: [offer], sellerTradeKey: w.seller.tradeKey, profiles: PROFILES, view: { kind: 'none' }, now: NOW })
    const after = readTrade({ tradeId: offer.id, messages: [offer, chat], sellerTradeKey: w.seller.tradeKey, profiles: PROFILES, view: { kind: 'none' }, now: NOW })
    expect(after).toEqual(before)
    expect(chatExtError({})).toBeNull()
    expect(chatExtError({ text: 'no' })).toContain('Unknown field')
    expect(parseOfferBody(w.offerBody({ ext: { 'chat/1': {} } }), PROFILES, new Set(['chat/1'])).ok).toBe(true)
    expect(parseOfferBody(w.offerBody({ ext: { 'chat/1': {} } }), PROFILES).ok).toBe(false)
    expect(parseOfferBody(w.offerBody({ ext: { 'chat/1': { text: 'no' } } }), PROFILES, new Set(['chat/1'])).ok).toBe(false)
  })
})
