/**
 * Restore must explain a contract from copies, keep peer wraps, and never loosen signing.
 * Covers: copies carry peer messages, older copies, waiting UI, hold/seen, full catch-up, settled stays settled.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { matchFilter, type Event as NostrEvent, type Filter } from 'nostr-tools'
import { stageOf } from '../../src/components/v03/stage'
import { viewerStateOf } from '../../src/components/v03/words'
import { pendingReofferAsk } from '../../src/protocol/v03/reoffer'
import { rumorFromMessage } from '../../src/protocol/v03/transport'
import { messageOf } from '../../src/state/v03/outbox'
import { joinCopyFragments, openCopyWrap, wrapCopy, type CopyState } from '../../src/state/v03/copies'
import { Table, type Phone } from './desks'
import { NOW, makeWorld, type World } from './world'

let w: World
beforeAll(async () => { w = await makeWorld() })
afterEach(() => {
  vi.doUnmock('../../src/nostr/relays')
  vi.resetModules()
  vi.useRealTimers()
})

const proposals = async (phone: Phone) => (await phone.view()).trade.proposals
const price = async (phone: Phone) => (await phone.view()).trade.agreement?.price
const supported = async (phone: Phone) => (await phone.view()).topUpSupported === true
const copyKey = (phone: Phone) => phone.keys.publicKey('copy')

async function toppedUpAndReleased(by: 'buyer' | 'seller') {
  const t = new Table(w)
  t.mint(w.buyer, 40_000, 'b2')
  const id = await t.lock()
  await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
  const asker = by === 'buyer' ? t.buyer : t.seller
  const answerer = by === 'buyer' ? t.seller : t.buyer
  await asker.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
  await t.run(async () => (await proposals(answerer)).some((item) => item.action.kind === 'amend' && item.action.topUp === 20_000))
  const proposal = (await proposals(answerer)).find((item) => item.action.kind === 'amend' && item.action.topUp)!
  await answerer.desk.approve(id, proposal.id)
  if (by === 'buyer') await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
  else await t.run(async () => (await t.buyer.view()).record.received.some((m) => m.type === 'lock' && (m.body.contract as { step?: string; tx?: string }).step === 'topup-sign' && Boolean((m.body.contract as { tx?: string }).tx)))
  await t.buyer.desk.completeTopUp(id, proposal.id)
  await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
  await t.buyer.desk.release(id)
  await t.run(t.both('settled'))
  return { t, id }
}

function openedCopies(phone: Phone, wraps: NostrEvent[]) {
  const secret = phone.keys.secret('copy')
  const self = copyKey(phone)
  const fragments = new Map<string, { id: string; part: number; parts: number; data: string }[]>()
  const copies: { trade: string; rumor?: unknown; state?: CopyState }[] = []
  for (const wrap of wraps) {
    const opened = openCopyWrap(wrap, secret, self)
    if (!opened) continue
    if (opened.payload) copies.push(opened.payload)
    if (opened.fragment) {
      const list = [...(fragments.get(opened.fragment.id) ?? []).filter((item) => item.part !== opened.fragment!.part), opened.fragment]
      fragments.set(opened.fragment.id, list)
    }
  }
  for (const list of fragments.values()) {
    const joined = joinCopyFragments(list)
    if (joined) copies.push(joined)
  }
  return copies
}

/** Rebuild this device's copies as an older build wrote them: no `peerMessages` field. */
function olderCopyWraps(phone: Phone, wraps: NostrEvent[]): NostrEvent[] {
  const secret = phone.keys.secret('copy')
  const self = copyKey(phone)
  const rebuilt: NostrEvent[] = []
  for (const copy of openedCopies(phone, wraps.filter((wrap) => wrap.tags[0]![1] === self))) {
    if (copy.state) {
      const { peerMessages, ...state } = copy.state
      void peerMessages
      rebuilt.push(...wrapCopy({ payload: { v: 1, trade: copy.trade, state }, secret, self, keepUntil: NOW + 86_400, now: NOW }))
    } else if (copy.rumor) {
      rebuilt.push(...wrapCopy({ payload: { v: 1, trade: copy.trade, rumor: copy.rumor as never }, secret, self, keepUntil: NOW + 86_400, now: NOW }))
    }
  }
  return rebuilt
}

async function restoreFromWraps(phone: Phone, wraps: NostrEvent[]) {
  phone.store.text.clear()
  phone.restart()
  await phone.desk.restore([], [])
  const keys = new Set((await phone.desk.inboxes()).map(({ key }) => key))
  for (const wrap of wraps) if (keys.has(wrap.tags[0]![1]!)) await phone.desk.receive(wrap)
  await phone.desk.tick().catch(() => {})
}

describe('copies carry the other trader\'s core messages', () => {
  it('puts the buyer propose on the seller state copy, with the original rumor id', async () => {
    const { t } = await toppedUpAndReleased('buyer')
    const copies = openedCopies(t.seller, t.published)
    const states = copies.map((copy) => copy.state).filter((item): item is CopyState => Boolean(item))
    const state = states.reduce((best, item) => (item.n >= best.n ? item : best))
    const view = await t.seller.view()
    const propose = view.record.received.find((m) => m.type === 'propose' && (m.body.amend as { topUp?: number } | undefined)?.topUp === 20_000)!
    expect(rumorFromMessage(propose, 'mutinynet')?.id).toBe(propose.id)
    expect(state.peerMessages?.some((rumor) => rumor.id === propose.id)).toBe(true)
    expect(view.record.receivedRumors?.some((rumor) => rumor.id === propose.id)).toBe(true)
  }, 120_000)

  it('carries a re-offer ask with expires and agreement, and a later withdraw', async () => {
    const t = new Table(w)
    t.mint(w.buyer, 40_000, 'b2')
    const id = await t.lock()
    await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
    await t.seller.desk.askReoffer(id, 120_000)
    await t.run(async () => (await t.buyer.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/ask'))
    const first = (await t.buyer.view()).record.received.find((message) => message.type === 'reoffer/1/ask')!
    expect(first.body.expires).toEqual(expect.any(Number))
    expect(first.body.agreement).toBe((await t.buyer.view()).trade.hash)
    await t.seller.desk.withdrawReoffer(id)
    await t.run(async () => (await t.buyer.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/withdraw'))
    await t.seller.desk.askReoffer(id, 130_000)
    await t.run(async () => (await t.buyer.view()).record.received.filter((message) => message.type === 'reoffer/1/ask').length === 2)
    const second = (await t.buyer.view()).record.received.filter((message) => message.type === 'reoffer/1/ask').at(-1)!
    expect(second.body.expires).toEqual(expect.any(Number))
    expect(second.body.agreement).toBe((await t.buyer.view()).trade.hash)
    await t.buyer.desk.agreeReoffer(id)
    await t.run(async () => (await t.seller.store.trade(id))!.received.some((message) => message.type === 'reoffer/1/agree'))
    // Peer messages ride on the next state copy. A top-up changes the copied state, so that copy is written.
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'amend' && item.action.topUp === 20_000))
    const proposal = (await proposals(t.seller)).find((item) => item.action.kind === 'amend' && item.action.topUp)!
    await t.seller.desk.approve(id, proposal.id)
    await t.run(async () => (await proposals(t.buyer))[0]?.approved === true)
    await t.buyer.desk.completeTopUp(id, proposal.id)
    await t.run(async () => (await price(t.buyer)) === 120_000 && (await price(t.seller)) === 120_000)
    const buyerCopies = openedCopies(t.buyer, t.published)
    const buyerStates = buyerCopies.map((copy) => copy.state).filter((item): item is CopyState => Boolean(item?.peerMessages?.length))
    const buyerState = buyerStates.reduce((best, item) => (item.n >= best.n ? item : best))
    const buyerCopied = buyerState.peerMessages!.map((rumor) => JSON.parse(rumor.content) as { type: string; body: Record<string, unknown> })
    const copiedAsks = buyerCopied.filter((item) => item.type === 'reoffer/1/ask')
    expect(copiedAsks.map((item) => item.body.expires)).toEqual([first.body.expires, second.body.expires])
    expect(copiedAsks.map((item) => item.body.agreement)).toEqual([first.body.agreement, second.body.agreement])
    expect(buyerCopied.some((item) => item.type === 'reoffer/1/withdraw')).toBe(true)
    const sellerCopies = openedCopies(t.seller, t.published)
    const sellerStates = sellerCopies.map((copy) => copy.state).filter((item): item is CopyState => Boolean(item?.peerMessages?.length))
    const sellerState = sellerStates.reduce((best, item) => (item.n >= best.n ? item : best))
    expect(sellerState.peerMessages!.some((rumor) => (JSON.parse(rumor.content) as { type: string }).type === 'reoffer/1/agree')).toBe(true)
    const copyWraps = t.published.filter((wrap) => wrap.tags[0]![1] === copyKey(t.buyer))
    await restoreFromWraps(t.buyer, copyWraps)
    const restored = (await t.buyer.desk.get(id))!
    expect(restored.record.received.some((message) => message.type === 'reoffer/1/withdraw')).toBe(true)
    expect(restored.record.received.filter((message) => message.type === 'reoffer/1/ask').map((message) => message.body.expires)).toEqual([first.body.expires, second.body.expires])
    expect(restored.record.received.filter((message) => message.type === 'reoffer/1/ask').map((message) => message.body.agreement)).toEqual([first.body.agreement, second.body.agreement])
    const messages = [...restored.record.sent.map(messageOf), ...restored.record.received]
    expect(pendingReofferAsk(messages, id, restored.trade.offer.buyer.key, restored.record.peer, {
      now: t.now, agreementHash: restored.trade.hash, live: restored.trade.state === 'locked',
    })).toBeNull()
  }, 120_000)

  it('refuses a peer rumor from the wrong author, and still restores the rest of the copy', async () => {
    const { t, id } = await toppedUpAndReleased('buyer')
    const copies = openedCopies(t.seller, t.published)
    const states = copies.map((copy) => copy.state).filter((item): item is CopyState => Boolean(item?.peerMessages?.length))
    const state = states.reduce((best, item) => (item.n >= best.n ? item : best))
    const sellerKey = t.seller.keys.publicKey((await t.seller.view()).record.tradeKeyName)
    const forged = { ...state, peerMessages: state.peerMessages!.map((rumor) => ({ ...rumor, pubkey: sellerKey })) }
    t.seller.store.text.clear()
    t.seller.restart()
    await t.seller.desk.restore([], [])
    const wraps = wrapCopy({
      payload: { v: 1, trade: id, state: forged },
      secret: t.seller.keys.secret('copy'), self: copyKey(t.seller), keepUntil: NOW + 86_400, now: NOW,
    })
    for (const wrap of wraps) await t.seller.desk.receive(wrap)
    for (const copy of copies) {
      if (!copy.rumor) continue
      for (const wrap of wrapCopy({ payload: { v: 1, trade: id, rumor: copy.rumor as never }, secret: t.seller.keys.secret('copy'), self: copyKey(t.seller), keepUntil: NOW + 86_400, now: NOW })) {
        await t.seller.desk.receive(wrap)
      }
    }
    await t.seller.desk.tick().catch(() => {})
    const view = (await t.seller.desk.get(id))!
    expect(view.record.received.some((m) => m.type === 'propose')).toBe(false)
    expect(view.record.restored).toBe(true)
  }, 120_000)
})

describe('an older copy without peer messages', () => {
  it('restores as before, waits instead of stopping, and does not sign', async () => {
    const { t, id } = await toppedUpAndReleased('buyer')
    const older = olderCopyWraps(t.seller, t.published)
    expect(older.length).toBeGreaterThan(0)
    expect(openedCopies(t.seller, older).every((copy) => !copy.state?.peerMessages)).toBe(true)
    await restoreFromWraps(t.seller, older)
    const view = (await t.seller.desk.get(id))!
    expect(view.record.received.map((m) => m.type)).toEqual(['offer'])
    expect(view.record.place.kind).toBe('unknown')
    expect(view.record.place).toMatchObject({ pending: 'messages' })
    const stage = stageOf('seller', viewerStateOf({ trade: view.trade, record: view.record, restoring: true }))
    expect(stage.headline).toBe('Finding the rest of this trade…')
    expect(stage.key).toBe('unknown')
    await expect(t.seller.desk.release(id)).rejects.toThrow(/not available/)
    const peer = t.published.filter((wrap) => wrap.tags[0]![1] !== copyKey(t.seller) && wrap.tags[0]![1] !== copyKey(t.buyer))
    for (const wrap of peer) await t.seller.desk.receive(wrap)
    await t.seller.desk.tick().catch(() => {})
    const healed = (await t.seller.desk.get(id))!
    expect(healed.record.place.kind).toBe('settled')
    expect(healed.trade.agreement?.price).toBe(120_000)
  }, 120_000)

  it('a live trade that is not restored still shows the stop screen for an unknown spend', () => {
    const stage = stageOf('seller', { state: 'locked', reason: null, placeKind: 'unknown' })
    expect(stage.headline).toBe('BFire cannot explain where the money went')
  })
})

describe('peer wraps are not lost', () => {
  it('holds a propose that arrives before the trade exists, even when restore mode is off', async () => {
    const t = new Table(w)
    t.mint(w.buyer, 40_000, 'b2')
    const id = await t.lock()
    await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'amend' && item.action.topUp === 20_000))
    const listingKey = t.seller.desk.listingKey('bitaxe')
    const older = olderCopyWraps(t.seller, t.published)
    const later = t.published.filter((wrap) => wrap.tags[0]![1] === listingKey)
    t.seller.store.text.clear()
    t.seller.restart()
    await t.seller.desk.addListing(t.listing)
    expect(await t.seller.desk.restoring()).toBe(false)
    const { openTradeWrap } = await import('../../src/protocol/v03/transport')
    for (const wrap of later) {
      const message = openTradeWrap(wrap, t.seller.keys.secret('listing/bitaxe'), listingKey)
      if (message?.type === 'offer') continue
      await t.seller.desk.receive(wrap)
    }
    expect(await t.seller.store.trade(id)).toBeNull()
    await t.seller.desk.restore([], [])
    for (const wrap of older) await t.seller.desk.receive(wrap)
    await t.seller.desk.tick().catch(() => {})
    const view = (await t.seller.desk.get(id))!
    expect(view.record.received.some((m) => m.type === 'propose')).toBe(true)
    expect(view.record.id).toBe(id)
  }, 120_000)

  it('runDesk retries a wrap the desk did not store, and asks with no start time when restore starts', async () => {
    const stored: NostrEvent[] = []
    const queries: Filter[] = []
    vi.resetModules()
    vi.doMock('../../src/nostr/relays', () => ({
      publishEvent: async () => ({ ok: ['wss://seller.example.com'], failed: [], reasons: {} }),
      subscribeEvents: () => ({ close: () => undefined }),
      queryEvents: async (filter: Filter) => {
        queries.push(filter)
        return stored.filter((wrap) => matchFilter(filter, wrap))
      },
      onRelayReconnect: () => () => undefined,
    }))
    const { runDesk } = await import('../../src/state/v03/browser')
    const t = new Table(w)
    t.mint(w.buyer, 40_000, 'b2')
    const id = await t.lock()
    await t.run(async () => (await supported(t.buyer)) && (await supported(t.seller)))
    await t.buyer.desk.propose(id, { amend: { price: 120_000, topUp: 20_000 } })
    await t.run(async () => (await proposals(t.seller)).some((item) => item.action.kind === 'amend'))
    const listingKey = t.seller.desk.listingKey('bitaxe')
    const { openTradeWrap } = await import('../../src/protocol/v03/transport')
    stored.push(...t.published.filter((wrap) => {
      if (wrap.tags[0]![1] !== listingKey) return false
      return openTradeWrap(wrap, t.seller.keys.secret('listing/bitaxe'), listingKey)?.type !== 'offer'
    }))
    const older = olderCopyWraps(t.seller, t.published)
    t.seller.store.text.clear()
    t.seller.restart()
    await t.seller.desk.addListing(t.listing)
    const stop = runDesk(t.seller.desk)
    await vi.waitFor(() => expect(queries.length).toBeGreaterThan(0))
    expect(await t.seller.store.trade(id)).toBeNull()
    queries.length = 0
    await t.seller.desk.restore([], [])
    stored.push(...older)
    await vi.waitFor(async () => {
      expect(queries.some((filter) => filter.since == null)).toBe(true)
      const view = await t.seller.desk.get(id)
      expect(view?.record.received.some((m) => m.type === 'propose')).toBe(true)
    }, { timeout: 15_000 })
    stop()
  }, 120_000)
})

describe('follow does not forget a finished place', () => {
  it('never overwrites a saved settled place with unknown, and still allows unknown to become settled', async () => {
    const { t, id } = await toppedUpAndReleased('buyer')
    const settled = (await t.seller.view()).record
    expect(settled.place.kind).toBe('settled')
    await t.seller.store.saveTrade({
      ...settled,
      closed: false,
      lookAt: 0,
      received: settled.received.filter((m) => m.type === 'offer'),
      receivedRumors: settled.receivedRumors?.filter((rumor) => rumor.id === id),
    })
    await t.seller.desk.tick().catch(() => {})
    expect((await t.seller.view()).record.place.kind).toBe('settled')

    await t.seller.store.saveTrade({
      ...(await t.seller.view()).record,
      closed: false,
      lookAt: 0,
      place: { kind: 'unknown', agreementHash: settled.place.kind === 'settled' ? settled.place.agreementHash : '', txid: settled.place.kind === 'settled' ? settled.place.txid : '' },
      received: settled.received,
      receivedRumors: settled.receivedRumors,
    })
    await t.seller.desk.tick().catch(() => {})
    expect((await t.seller.view()).record.place.kind).toBe('settled')
  }, 120_000)
})
