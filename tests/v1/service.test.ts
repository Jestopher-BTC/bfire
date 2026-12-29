import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bytesToHex } from '../../src/lib/bytes'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v1/agreement'
import type { BondContract } from '../../src/ark/bondEscrow1/contract'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { buildAmendTx, buildSettleTx, combineSignatures, signFor } from '../../src/ark/bondEscrow1/transactions'
import type { UnsignedOffchainTx } from '../../src/ark/offchain'
import { DEADLINE, makeWorld, type World } from './world'

let w: World
let first: BondContract
let next: BondContract
const LOCK = 'ab'.repeat(32)
type Coin = Record<string, unknown> & { txid: string; vout: number }

function service(coins: Coin[], txs: Record<string, string> = {}, provider: Record<string, unknown> = {}) {
  const indexer = {
    getVtxos: async ({ outpoints = [] }: { outpoints?: { txid: string; vout: number }[] }) => ({
      vtxos: coins.filter((c) => outpoints.some((o) => o.txid === c.txid && o.vout === c.vout)),
    }),
    getVirtualTxs: async (ids: string[]) => ({ txs: ids.map((id) => txs[id]).filter(Boolean) }),
  }
  return new BondService(w.client, { getInfo: async () => w.info, ...provider } as never, indexer as never)
}
const coin = (contract: BondContract, txid: string, over: Record<string, unknown> = {}): Coin => ({
  txid, vout: 0, value: contract.total, script: bytesToHex(contract.pkScript), status: { confirmed: true }, createdAt: new Date(), isUnrolled: false,
  isSpent: false, isSwept: false, spentBy: '', expiresAt: new Date((DEADLINE + 200_000) * 1000), ...over,
})
const spentBy = (txid: string) => ({ isSpent: true, spentBy: 'cd'.repeat(32), arkTxId: txid })
const signed = async (tx: UnsignedOffchainTx) =>
  combineSignatures(tx, [await signFor(tx, w.buyer.identity, [0]), await signFor(tx, w.seller.identity, [0])])

beforeAll(async () => {
  w = await makeWorld()
  const base = service([])
  first = await base.contract(agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty))
  const amended = applyAmend(first.agreement, { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }, bondEscrow1)
  if (!amended.ok) throw new Error(amended.error)
  next = await base.contract(amended.value)
})
afterAll(() => w.client.dispose())

describe('operator service', () => {
  it('reads none, locked and swept', async () => {
    expect(await service([]).status(first, LOCK)).toEqual({ kind: 'none' })
    expect(await service([coin(first, LOCK)]).status(first, LOCK)).toMatchObject({ kind: 'locked', expiry: DEADLINE + 200_000 })
    expect((await service([coin(first, LOCK, { isSwept: true })]).status(first, LOCK)).kind).toBe('swept')
  })
  it('follows an amendment and then a settlement', async () => {
    const move = await signed(buildAmendTx(first, next, { txid: LOCK, vout: 0 }, w.info))
    const id = move.arkTx.id
    const pay = await signed(buildSettleTx(next, { txid: id, vout: 0 }, bondEscrow1.release(next.agreement), w.info))
    const txs = { [id]: move.arkTxPsbt, [pay.arkTx.id]: pay.arkTxPsbt }
    const known = () => [next]
    const open = service([coin(first, LOCK, spentBy(id)), coin(next, id)], txs)
    expect(await open.status(first, LOCK, known)).toMatchObject({ kind: 'locked', coin: { txid: id }, contract: { hash: next.hash } })
    expect(await open.status(first, LOCK)).toMatchObject({ kind: 'spent', result: { kind: 'unknown' } })
    const done = service([coin(first, LOCK, spentBy(id)), coin(next, id, spentBy(pay.arkTx.id))], txs)
    expect(await done.status(first, LOCK, known)).toMatchObject({ kind: 'spent', result: { kind: 'settled', allocation: { buyer: 45_000, seller: 200_000 } } })
  })
  it('does not believe an operator that shows false data', async () => {
    const pay = await signed(buildSettleTx(first, { txid: LOCK, vout: 0 }, bondEscrow1.release(first.agreement), w.info))
    const refund = await signed(buildSettleTx(first, { txid: LOCK, vout: 0 }, bondEscrow1.refund(first.agreement), w.info))
    const id = pay.arkTx.id
    await expect(service([coin(first, LOCK, { value: 1 })]).status(first, LOCK)).rejects.toThrow('different contract output')
    await expect(service([coin(first, LOCK, { script: '00' })]).status(first, LOCK)).rejects.toThrow('different contract output')
    await expect(service([coin(first, LOCK, spentBy(id))], { [id]: refund.arkTxPsbt }).status(first, LOCK)).rejects.toThrow('did not show')
    await expect(service([coin(first, LOCK, spentBy(id))]).status(first, LOCK)).rejects.toThrow('did not show')
    await expect(service([], {}, { submitTx: async () => ({ arkTxid: 'ee'.repeat(32), signedCheckpointTxs: [] }) }).submit(pay)).rejects.toThrow('different transaction')
  })
  it('stops before a signature when the operator or the coins are not safe', async () => {
    for (const change of [{ dust: 1000n }, { unilateralExitDelay: 1n }, { network: 'bitcoin' }, { signerPubkey: `02${w.buyer.contractKey}` }]) {
      await expect(service([], {}, { getInfo: async () => ({ ...w.info, ...change }) }).checkedInfo(first.agreement)).rejects.toThrow()
    }
    const mine = w.coin(w.buyer, 1000, 'b1')
    const live = (over: Record<string, unknown>) => service([{ ...coin(first, mine.txid), value: 1000, ...over }]).assertCoins([mine], DEADLINE)
    await expect(live({})).resolves.toBeUndefined()
    for (const change of [{ value: 999 }, { isSwept: true }, { isUnrolled: true }, spentBy(LOCK), { expiresAt: new Date((DEADLINE + 172_799) * 1000) }, { expiresAt: undefined }]) {
      await expect(live(change)).rejects.toThrow()
    }
    await expect(service([]).assertCoins([mine], DEADLINE)).rejects.toThrow('not available')
  })
})
