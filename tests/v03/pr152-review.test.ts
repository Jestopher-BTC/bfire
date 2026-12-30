/** Review of #152 at a9084d8. Each test fails there. */
import { finalizeEvent, generateSecretKey, getPublicKey, type Event as NostrEvent } from 'nostr-tools/pure'
import { beforeAll, describe, expect, it } from 'vitest'
import { parseOfferBody } from '../../src/protocol/v03/agreement'
import { PACKAGE2_EXTENSIONS } from '../../src/protocol/v03/ext'
import {
  REPUTATION_RECEIPT_KIND, REPUTATION_REVIEW_KIND, parseReceiptEvent, unsignedReceiptEvent, verifiedCompletedTrades,
} from '../../src/protocol/v03/reputation'
import { PROFILES, makeWorld, type World } from './world'

const buyer = generateSecretKey()
const seller = generateSecretKey()
const receipt = (role: 'buyer' | 'seller', d = 'bitaxe', createdAt = 100) => {
  const [mine, other] = role === 'buyer' ? [buyer, seller] : [seller, buyer]
  return finalizeEvent(unsignedReceiptEvent({
    tradeId: 'aa'.repeat(32), terms: 'bb'.repeat(32), author: getPublicKey(mine), counterparty: getPublicKey(other), role,
    outcome: 'settled', listing: `30402:${getPublicKey(seller)}:${d}`, createdAt,
  }), mine)
}

describe('review of #152', () => {
  let w: World
  beforeAll(async () => { w = await makeWorld() })

  it('R1: does not use the kinds of the Gamma Markets spec (30405 collections, 30406 shipping options)', () => {
    expect([30405, 30406]).not.toContain(REPUTATION_RECEIPT_KIND)
    expect([30405, 30406]).not.toContain(REPUTATION_REVIEW_KIND)
  })

  it.each([
    ['an unknown field', { 'delivery/1': { method: 'ship', street: '14 Market Street' } }],
    ['a bad method', { 'delivery/1': { method: 'drone' } }],
    ['chat terms', { 'chat/1': { anything: 1 } }],
    ['a false seller identity', { 'reputation/1': { buyer: 'cc'.repeat(32), seller: 'dd'.repeat(32) } }],
  ])('R2: refuses an offer whose extension terms have %s', (_, ext) => {
    expect(parseOfferBody(w.offerBody({ ext: ext as never }), PROFILES, PACKAGE2_EXTENSIONS).ok).toBe(false)
  })

  it('R3: a relay cannot hide a real receipt with a newer event that has a false signature', () => {
    const real = receipt('buyer')
    // A plain copy, as it comes from a relay.
    const forged = JSON.parse(JSON.stringify({ ...real, created_at: real.created_at + 1, id: 'ff'.repeat(32) })) as NostrEvent
    expect(verifiedCompletedTrades([real, receipt('seller')])).toHaveLength(1)
    expect(verifiedCompletedTrades([real, forged, receipt('seller')])).toHaveLength(1)
  })

  it('R4: a normal item name does not make a receipt invalid', () => {
    expect(parseReceiptEvent(receipt('seller', '10 speed road bike')).ok).toBe(true)
  })
})
