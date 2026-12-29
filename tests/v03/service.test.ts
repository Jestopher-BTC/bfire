import { beforeAll, describe, expect, it } from 'vitest'
import { bytesToHex } from '../../src/lib/bytes'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v03/agreement'
import { buildBondContract, contractIdentity, type BondContract } from '../../src/ark/bondEscrow1/contract'
import { BondService } from '../../src/ark/bondEscrow1/service'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { buildAmend, buildLock, buildSettleTx, combineSignatures, signFor } from '../../src/ark/bondEscrow1/transactions'
import type { UnsignedOffchainTx } from '../../src/ark/offchain'
import { DEADLINE, NOW, makeWorld, type World } from './world'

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
  return new BondService({ getInfo: async () => w.info, ...provider } as never, indexer as never, () => NOW)
}
const coin = (contract: BondContract, txid: string, over: Record<string, unknown> = {}): Coin => ({
  txid, vout: 0, value: contract.total, script: bytesToHex(contract.pkScript), status: { confirmed: true }, createdAt: new Date(), isUnrolled: false,
  isSpent: false, isSwept: false, spentBy: '', expiresAt: new Date((DEADLINE + 200_000) * 1000), ...over,
})
const spentBy = (txid: string) => ({ isSpent: true, spentBy: 'cd'.repeat(32), arkTxId: txid })
const signed = async (tx: UnsignedOffchainTx, c: BondContract) =>
  combineSignatures(tx, [await signFor(tx, contractIdentity(w.buyer.secret, c), [0]), await signFor(tx, contractIdentity(w.seller.secret, c), [0])])

beforeAll(async () => {
  w = await makeWorld()
  first = buildBondContract(agreementFromOffer('cc'.repeat(32), w.offerBody(), w.sellerParty))
  const amended = applyAmend(first.agreement, { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } }, bondEscrow1)
  if (!amended.ok) throw new Error(amended.error)
  next = buildBondContract(amended.value)
})

describe('operator service', () => {
  it('reads none, locked and swept', async () => {
    expect(await service([]).status(first, LOCK)).toEqual({ kind: 'none' })
    expect(await service([coin(first, LOCK)]).status(first, LOCK)).toMatchObject({ kind: 'locked', coin: { txid: LOCK, expiresAt: DEADLINE + 200_000 } })
    expect((await service([coin(first, LOCK, { isSwept: true })]).status(first, LOCK)).kind).toBe('swept')
    expect((await service([coin(first, LOCK, { isUnrolled: true })]).status(first, LOCK)).kind).toBe('published')
  })
  it('follows an amendment and then a settlement', async () => {
    const move = await signed(buildAmend(first, next, { txid: LOCK, vout: 0, expiresAt: DEADLINE + 200_000 }, w.live()).tx, first)
    const id = move.arkTx.id
    const pay = await signed(buildSettleTx(next, { txid: id, vout: 0 }, bondEscrow1.release(next.agreement), w.info), next)
    const txs = { [id]: move.arkTxPsbt, [pay.arkTx.id]: pay.arkTxPsbt }
    const known = () => [next]
    const open = service([coin(first, LOCK, spentBy(id)), coin(next, id)], txs)
    expect(await open.status(first, LOCK, known)).toMatchObject({ kind: 'locked', coin: { txid: id }, contract: { hash: next.hash } })
    expect(await open.status(first, LOCK)).toMatchObject({ kind: 'spent', result: { kind: 'unknown' } })
    expect(await open.status(first, LOCK, known)).not.toHaveProperty('exposed')
    const attacked = service([coin(first, LOCK, { ...spentBy(id), isUnrolled: true }), coin(next, id)], txs)
    expect(await attacked.status(first, LOCK, known)).toMatchObject({ kind: 'locked', coin: { txid: id }, exposed: [LOCK] })
    const done = service([coin(first, LOCK, spentBy(id)), coin(next, id, spentBy(pay.arkTx.id))], txs)
    expect(await done.status(first, LOCK, known)).toMatchObject({ kind: 'spent', result: { kind: 'settled', allocation: { buyer: 45_000, seller: 200_000 } } })
  })
  it('does not believe an operator that shows false data', async () => {
    const pay = await signed(buildSettleTx(first, { txid: LOCK, vout: 0 }, bondEscrow1.release(first.agreement), w.info), first)
    const refund = await signed(buildSettleTx(first, { txid: LOCK, vout: 0 }, bondEscrow1.refund(first.agreement), w.info), first)
    const id = pay.arkTx.id
    await expect(service([coin(first, LOCK, { value: 1 })]).status(first, LOCK)).rejects.toThrow('different contract output')
    await expect(service([coin(first, LOCK, { script: '00' })]).status(first, LOCK)).rejects.toThrow('different contract output')
    await expect(service([coin(first, LOCK, spentBy(id))], { [id]: refund.arkTxPsbt }).status(first, LOCK)).rejects.toThrow('did not show')
    await expect(service([coin(first, LOCK, spentBy(id))]).status(first, LOCK)).rejects.toThrow('did not show')
    await expect(service([], {}, { submitTx: async () => ({ arkTxid: 'ee'.repeat(32), signedCheckpointTxs: [] }) }).submit(pay)).rejects.toThrow('different transaction')
  })
  it('gives the builders the facts that stop an unsafe lock', async () => {
    const buyer = w.coin(w.buyer, 150_000, 'b1')
    const seller = w.coin(w.seller, 100_000, 'c1')
    const build = async (over: Record<string, unknown> = {}, info: Record<string, unknown> = {}) => {
      const shown = [buyer, seller].map((c) => ({ ...coin(first, c.txid), value: c.value, ...(c === buyer ? over : {}) }))
      const op = service(shown, {}, { getInfo: async () => ({ ...w.info, ...info }) })
      const [b, s] = [await op.liveCoins([buyer]), await op.liveCoins([seller])]
      return buildLock(first, { buyer: { coins: b, change: w.buyer.payout }, seller: { coins: s, change: w.seller.payout } }, await op.live())
    }
    await expect(build()).resolves.toBeTruthy()
    for (const change of [{ value: 1 }, { isSwept: true }, { isUnrolled: true }, spentBy(LOCK)]) await expect(build(change)).rejects.toThrow('A coin')
    for (const expiresAt of [new Date((DEADLINE + 172_799) * 1000), undefined]) await expect(build({ expiresAt })).rejects.toThrow('expire')
    for (const change of [{ dust: 1000n }, { unilateralExitDelay: 1n }, { network: 'bitcoin' }, { signerPubkey: `02${w.buyer.contractKey}` }]) {
      await expect(build({}, change)).rejects.toThrow('operator')
    }
    await expect(service([]).liveCoins([buyer])).rejects.toThrow('not available')
  })
})
