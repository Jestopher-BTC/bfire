import { afterEach, expect, it, vi } from 'vitest'
import * as prRt from '../src/protocol/tradeRuntime'
import * as prPol from '../src/protocol/tradeSyncPolicy'
import { verifyTradeEvent, type VerifiedTradeEvent } from '../src/protocol/tradeReducer'
import { lockedLiveTrade } from './helpers/lockedLiveTrade'
import type { Role, Session, StoredTrade } from '../src/types'
const LIB = { new: { rt: prRt, pol: prPol } }
type V = keyof typeof LIB
afterEach(() => vi.useRealTimers())
const ok = (e: any): VerifiedTradeEvent => verifyTradeEvent({ rumorId: e.rumorId, authorTradePubkey: e.authorTradePubkey, createdAt: e.createdAt, payload: e.envelope })!
const HOP = 1300 // 300 ms receipt delay in the app + 1 s for the relays

async function run(bv: V, sv: V, mode: 'old' | 'today') {
  const t = await lockedLiveTrade(); let now = 1_800_000_000_000
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now)
  const mk = (role: Role, session: Session, v: V) => ({ role, session, lib: LIB[v], pol: LIB[v].pol.createTradeSyncPolicy(), ack: 0, resync: 0, state: 0,
    s: LIB[v].rt.createOfferTrade({ listing: { ...t.listing, timeoutSec: 30 * 86400 }, tradeId: 'trade_loop', session, demo: false, userRole: role, actors: t.stored(role).actors, buyerLud16: 'b@w.com', sellerLud16: 's@w.com' }) as StoredTrade })
  const b = mk('buyer', t.buyer, bv), s = mk('seller', t.seller, sv)
  type D = typeof b
  const other = (d: D) => (d === b ? s : b)
  let q: { at: number; to: D; e: VerifiedTradeEvent }[] = []
  const send = (d: D, e: any) => { d[e.envelope.type === 'trade.ack' ? 'ack' : e.envelope.type === 'trade.resync' ? 'resync' : 'state']++; q.push({ at: now + HOP, to: other(d), e: ok(e) }) }
  const act = (d: D, type: any, body: any = {}) => { const r = d.lib.rt.applyLocalAction(d.s, d.session, d.role, type, body); d.s = r.stored; return r.event }
  // Saved by an app from before 27 December: `n` control messages, and then the state message, share one row of numbers.
  const oldStyle = (d: D, type: any, body: any, n: number) => {
    const from = d.s.events?.length ?? 0
    for (let i = 0; i < n; i++) act(d, 'trade.resync', { missingFrom: 1 })
    act(d, type, body)
    const base = 0
    d.s = JSON.parse(JSON.stringify({ ...d.s, events: d.s.events!.map((e, i) => { if (i < from) return e; const x = { ...e.envelope.body }; delete (x as any).controlOutOfBand; delete (x as any).controlBeforeState; return { ...e, rumorId: `${e.rumorId}o${i}`, envelope: { ...e.envelope, seq: base + (i - from) + 1, body: x } } }) }))
    return d.s.events!.at(-1)!
  }
  const recv = (d: D, e: VerifiedTradeEvent) => {
    const r = d.lib.rt.applyVerifiedEvent(d.s, e, d.session); d.s = r.stored
    const dec = d.lib.pol.decideIncomingTradeSync({ stored: d.s, selfTradePubkey: d.session.tradePubkey!, envelope: e.envelope, authorTradePubkey: e.authorTradePubkey, applied: r.applied, duplicate: r.duplicate, needsResync: r.needsResync, policy: d.pol } as any)
    if (dec.resync && d.pol.shouldEmitResync(d.s.id)) { d.pol.markResync(d.s.id); send(d, act(d, 'trade.resync', { missingFrom: d.lib.rt.resyncMissingFrom(d.s, other(d).session.tradePubkey!) })) }
    if (dec.respondToResync) { d.pol.markResyncResponse(d.s.id); for (const x of d.lib.rt.eventsForResync(d.s, d.session.tradePubkey!, (e.envelope.body as any).missingFrom)) if (!['trade.ack', 'trade.resync'].includes(x.envelope.type)) send(d, x) }
    if (!dec.resync && !dec.respondToResync && e.envelope.type !== 'trade.resync' && dec.ack) send(d, act(d, 'trade.ack'))
  }
  if (mode === 'old') {
    send(b, oldStyle(b, 'trade.offer', b.lib.rt.offerBodyFor(b.s, b.session), 2))
    const e0 = q.shift()!; now += HOP; vi.setSystemTime(now); recv(s, e0.e); q = []
    send(s, oldStyle(s, 'trade.accept', { sellerArkPk: s.s.actors.sellerArkPk }, 27))
  } else {
    // Numbered by today's app. Each side's first chat is lost once, then everything is delivered.
    send(b, act(b, 'trade.offer', b.lib.rt.offerBodyFor(b.s, b.session)))
    const e0 = q.shift()!; now += HOP; vi.setSystemTime(now); recv(s, e0.e); q = []
    act(s, 'trade.chat', { text: 'Saturday works.', msgId: 'm1' })
    send(s, act(s, 'trade.accept', { sellerArkPk: s.s.actors.sellerArkPk }))
  }
  b.ack = b.resync = s.ack = s.resync = 0
  const start = now, atEnd = now + 2 * 60_000
  while (q.length) { q.sort((x, y) => x.at - y.at); if (q[0]!.at > atEnd) break; const n = q.shift()!; now = Math.max(now, n.at); vi.setSystemTime(now); recv(n.to, n.e) }
  const later = now + 72 * 3600_000; vi.setSystemTime(later)
  const red = b.lib.rt.reducedFromStored(b.lib.rt.healStoredTrade(JSON.parse(JSON.stringify(b.s))))
  return { gapOpenAfter72h: red.needsResync, asksFrom: b.lib.rt.resyncMissingFrom(b.s, s.session.tradePubkey!), sellerResends: s.lib.rt.pendingResend(s.s, s.session.tradePubkey!).length, mode, buyer: bv, seller: sv, receipts: b.ack + s.ack, resyncs: b.resync + s.resync, stopped: q.length === 0, activeSec: Math.round((now - start) / 1000), saved: b.s.events!.length, stage: b.s.trade.stage }
}
for (const mode of ['old', 'today'] as const) for (const [bv, sv] of [['new', 'new']] as [V, V][])
  it(`${mode} numbering: buyer ${bv}, seller ${sv} goes quiet`, async () => {
    const r = await run(bv, sv, mode); process.stderr.write(`LOOP ${JSON.stringify(r)}\n`)
    expect(r.stage).toBe('accepted'); expect(r.stopped).toBe(true); expect(r.gapOpenAfter72h).toBe(false)
  }, 120_000)
