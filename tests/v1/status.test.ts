import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bytesToHex } from '../../src/lib/bytes'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v1/agreement'
import { buildBondContract, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { classifySpend } from '../../src/ark/bondEscrow1/status'
import { addressScript, bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { assertPeerSignature, buildSettleTx, signFor } from '../../src/ark/bondEscrow1/transactions'
import { makeWorld, type World } from './world'

let w: World
let now: BondContract
let next: BondContract
beforeAll(async () => {
  w = await makeWorld()
  const first = agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty)
  const amended = applyAmend(first, { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }, bondEscrow1)
  if (!amended.ok) throw new Error(amended.error)
  now = await buildBondContract(first, w.client)
  next = await buildBondContract(amended.value, w.client)
})
afterAll(() => w.client.dispose())
const read = (outputs: [string, number][], known = [next]) =>
  classifySpend(now, { txid: 'ab'.repeat(32), outputs: outputs.map(([address, sats]) => ({ scriptHex: bytesToHex(addressScript(address)), sats })) }, known)

describe('contract status', () => {
  it('explains each valid spend', () => {
    expect(read([[w.seller.payout, 200_000], [w.buyer.payout, 50_000]])).toEqual({ kind: 'settled', allocation: { buyer: 50_000, seller: 200_000 } })
    expect(read([[w.seller.payout, 250_000]])).toEqual({ kind: 'settled', allocation: { buyer: 0, seller: 250_000 } })
    expect(read([[w.fallback, 250_000]]).kind).toBe('expired')
    expect(read([[next.address, 245_000], [w.seller.payout, 5_000]]).kind).toBe('amended')
  })
  it('does not guess', () => {
    const cases: [string, number][][] = [
      [[next.address, 245_000], [w.buyer.payout, 5_000]],
      [[next.address, 245_000], [w.stranger.payout, 5_000]],
      [[next.address, 250_000]],
      [[w.stranger.payout, 250_000]],
      [[w.seller.payout, 200_000], [w.stranger.payout, 50_000]],
      [[w.fallback, 249_000]],
      [],
    ]
    for (const outputs of cases) expect(read(outputs).kind).toBe('unknown')
    expect(read([[next.address, 245_000], [w.seller.payout, 5_000]], []).kind).toBe('unknown')
  })
})

it('names the reason when the other device signed a different payout', async () => {
  const coin = { txid: 'ab'.repeat(32), vout: 0 }
  const expected = buildSettleTx(now, coin, { buyer: 150_000, seller: 100_000 }, w.info)
  const other = await signFor(buildSettleTx(now, coin, { buyer: 149_000, seller: 101_000 }, w.info), w.seller.identity, [0])
  expect(() => assertPeerSignature({ expected, received: other, signers: new Map([[0, [w.seller.contractKey]]]) })).toThrow('different transaction')
})
