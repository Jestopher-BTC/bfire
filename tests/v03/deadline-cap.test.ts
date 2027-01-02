/**
 * Mutinynet-realistic deadline and expiry checks.
 * Live Mutinynet batches last about 7 days. A sample indexer coin had
 * createdAt 1798564057 and expiresAt 1799164871 (lifetime 600814 s).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { expiryError, EXPIRY_MARGIN_SEC } from '../../src/ark/bondEscrow1/terms'
import { OFFER_SLACK_SEC, offerDeadlineError, v03WindowSec } from '../../src/ark/bondEscrow1/coinLifetime'
import { deadlineWhenWords, expiryDeadlineMessage, latestDeadlineSec } from '../../src/ark/bondEscrow1/deadlineCap'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { Table } from './desks'
import { makeWorld, type World } from './world'

/** Observed Mutinynet batch lifetime, Unix seconds. */
const MUTINYNET_LIFE = 600_814
/** 2027-01-01 22:10 UTC, about 2:10 PM PT. */
const LOCK_AT = 1_798_841_400
/** Indexer wire value from a live Mutinynet VTXO. Seconds, not milliseconds. */
const WIRE_EXPIRES_AT = 1_799_164_871

let w: World
beforeAll(async () => { w = await makeWorld() })

describe('Mutinynet expiry source and units', () => {
  it('reads a unix-second batch expiry as seconds, and fails closed on a block-height Date', async () => {
    const service = new BondService(
      { getInfo: async () => w.info, submitTx: async () => ({ arkTxid: '', signedCheckpointTxs: [] }), finalizeTx: async () => {} } as never,
      {
        getVtxos: async () => ({
          vtxos: [{
            txid: 'ab'.repeat(32), vout: 0, value: 10_000, script: '00',
            status: { confirmed: true }, isUnrolled: false, isSwept: false, isSpent: false,
            createdAt: new Date((WIRE_EXPIRES_AT - MUTINYNET_LIFE) * 1000),
            expiresAt: new Date(WIRE_EXPIRES_AT * 1000),
          }],
        }),
        getVirtualTxs: async () => ({ txs: [] }),
      } as never,
      () => LOCK_AT,
    )
    const [coin] = await service.liveCoins([{ txid: 'ab'.repeat(32), vout: 0, value: 10_000, tapLeafScript: [], tapTree: new Uint8Array() }])
    expect(coin!.expiresAt).toBe(WIRE_EXPIRES_AT)
    expect(coin!.expiresAt).toBeLessThan(1e12)

    const height = new BondService(
      { getInfo: async () => w.info, submitTx: async () => ({ arkTxid: '', signedCheckpointTxs: [] }), finalizeTx: async () => {} } as never,
      {
        getVtxos: async () => ({
          vtxos: [{
            txid: 'cd'.repeat(32), vout: 0, value: 10_000, script: '00',
            status: { confirmed: true }, isUnrolled: false, isSwept: false, isSpent: false,
            createdAt: new Date(LOCK_AT * 1000),
            // A block height parsed as a Date lands in 1970. The check must not treat it as a deadline.
            expiresAt: new Date(800_000),
          }],
        }),
        getVirtualTxs: async () => ({ txs: [] }),
      } as never,
      () => LOCK_AT,
    )
    const [unsafe] = await height.liveCoins([{ txid: 'cd'.repeat(32), vout: 0, value: 10_000, tapLeafScript: [], tapTree: new Uint8Array() }])
    expect(Number.isNaN(unsafe!.expiresAt)).toBe(true)
    expect(expiryError(LOCK_AT + 86_400, unsafe!.expiresAt)).toMatch(/does not show/)
  })

  it('names the latest deadline in local time when coins expire too soon', () => {
    const expiry = LOCK_AT + MUTINYNET_LIFE
    const latest = latestDeadlineSec(expiry)
    const message = expiryError(latest + 1, expiry)
    expect(message).toBe(expiryDeadlineMessage(expiry))
    expect(message).toContain(`Latest possible deadline: ${deadlineWhenWords(latest)}`)
    expect(message).toContain(`the locked coins expire ${deadlineWhenWords(expiry)}`)
    expect(message).toContain('we keep 2 days to get your money out safely')
    expect(expiryError(latest, expiry)).toBeNull()
  })
})

describe('7-day Mutinynet lifetime and +1 day extension', () => {
  it('leaves about one day of extension room when coins are fresh at listing, and +1 day sits on that edge', () => {
    const window = v03WindowSec(MUTINYNET_LIFE)!
    expect(window).toBe(Math.min(14 * 86_400, MUTINYNET_LIFE - EXPIRY_MARGIN_SEC - OFFER_SLACK_SEC))
    const listed = LOCK_AT
    const expiry = listed + MUTINYNET_LIFE
    const deadline = listed + window
    const latest = latestDeadlineSec(expiry)
    // Window already subtracted 48 h margin and 24 h slack, so a fresh coin at listing leaves 24 h.
    expect(latest - deadline).toBe(OFFER_SLACK_SEC)
    expect(offerDeadlineError(deadline, expiry)).toBeNull()
    expect(expiryError(deadline + 86_400, expiry)).toBeNull()
    expect(expiryError(deadline + 86_400 + 1, expiry)).toMatch(/Latest possible deadline/)
  })

  it('refuses +1 day when the coins aged after listing, which is the listing window by design', () => {
    const window = v03WindowSec(MUTINYNET_LIFE)!
    const listed = LOCK_AT - 20 * 3600
    const offered = LOCK_AT
    const expiry = listed + MUTINYNET_LIFE
    const deadline = offered + window
    const latest = latestDeadlineSec(expiry)
    // Headroom is the 24 h slack minus the 20 h the coins already lived.
    expect(latest - deadline).toBe(OFFER_SLACK_SEC - 20 * 3600)
    expect(expiryError(deadline + 86_400, expiry)).toMatch(/Latest possible deadline/)
    expect(expiryError(deadline + 3 * 3600, expiry)).toBeNull()
  })

  it('stores the escrow batch expiry from the operator, not a later default', async () => {
    const t = new Table(w)
    const deadline = w.params.deadline
    // 18 h of extension room after the 48 h margin. Fresh Mutinynet coins would have more; aged coins have this.
    const expiry = deadline + EXPIRY_MARGIN_SEC + 18 * 3600
    t.expireCoinsAt(expiry)
    const id = await t.lock()
    const buyer = await t.buyer.view()
    const seller = await t.seller.view()
    expect(buyer.record.fundsExpireAt).toBe(expiry)
    expect(seller.record.fundsExpireAt).toBe(expiry)
    const place = buyer.record.place
    expect(place.kind).toBe('locked')
    if (place.kind !== 'locked') return
    const { buildBondContract } = await import('../../src/ark/bondEscrow1/contract')
    const status = await t.operator.service().status(buildBondContract(buyer.trade.agreement!), place.txid)
    expect(status.kind).toBe('locked')
    if (status.kind === 'locked') expect(status.coin.expiresAt).toBe(expiry)
    expect(expiryError(deadline + 86_400, buyer.record.fundsExpireAt)).toMatch(/Latest possible deadline/)
    expect(id).toBe(buyer.record.id)
  }, 60_000)
})
