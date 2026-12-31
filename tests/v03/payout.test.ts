/** Agreed payout on Bitcoin, with two complete desks. */
import { P2A, Transaction, timelockToSequence } from '@arkade-os/sdk'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { buildBondContract } from '../../src/ark/bondEscrow1/contract'
import {
  OMIT_ZERO_OUTPUTS, ONE_ALLOCATION_PER_OUTPUT, PAYOUT_ORDER, PAYOUT_SCRIPTS, buildPayoutTx, lastSafeTime, payoutOutputs,
} from '../../src/ark/bondEscrow1/payout'
import { addressScript, bondEscrow1, partyData } from '../../src/ark/bondEscrow1/terms'
import { decodePsbt } from '../../src/ark/offchain'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { TestBitcoin } from './bitcoin'
import { Table, type Phone } from './desks'
import { DEADLINE, makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 60_000 })

let w: World
beforeAll(async () => { w = await makeWorld() })

const read = (hex: string) => Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true })

async function lockTxid(phone: Phone) {
  return (await phone.view()).record.attempts.find(({ txid, signedAt, dead }) => txid && signedAt && !dead)!.txid!
}

/** Put the locked output on Bitcoin, as after a trader published it. */
async function onBitcoin(t: Table, bitcoin: TestBitcoin, confirmed = true) {
  const id = await t.buyer.id()
  const txid = await lockTxid(t.buyer)
  const hex = decodePsbt(t.operator.txs.get(txid)!).hex
  const copy = { v: 1 as const, tip: { txid, vout: 0 }, txs: [{ txid, hex }] }
  for (const phone of [t.buyer, t.seller]) {
    const record = (await phone.store.trade(id))!
    record.exit = copy
    await phone.store.saveTrade(record)
    phone.extra = {
      exit: {
        indexer: { getVtxoChain: async () => ({ chain: [] }), getVirtualTxs: async () => ({ txs: [] }) } as never,
        bitcoin: bitcoin as never,
        fees: bitcoin.fees,
      },
    }
    phone.restart()
    const again = (await phone.store.trade(id))!
    again.lookAt = 0
    again.slowAt = 0
    await phone.store.saveTrade(again)
  }
  if (confirmed) bitcoin.confirm(txid, hex, { height: bitcoin.height, time: t.now })
  else {
    bitcoin.raw.set(txid, hex)
    bitcoin.mempool.add(txid)
  }
  t.operator.unrolled.add(txid)
  return { id, txid }
}

const tick = async (t: Table, bitcoin: TestBitcoin) => {
  bitcoin.time = t.now
  for (const phone of [t.buyer, t.seller]) {
    const record = (await phone.store.trade(await phone.id()))!
    record.lookAt = 0
    await phone.store.saveTrade(record)
    await phone.round()
  }
}

describe('payout on Bitcoin', () => {
  it('uses seller then buyer, omits 0, and pays only the payout scripts', async () => {
    expect(PAYOUT_ORDER).toEqual(['seller', 'buyer'])
    expect(OMIT_ZERO_OUTPUTS).toBe(true)
    expect(PAYOUT_SCRIPTS).toBe('payout')
    expect(ONE_ALLOCATION_PER_OUTPUT).toBe(true)
    const t = new Table(w)
    await t.lock()
    const terms = (await t.buyer.view()).record.terms!
    const contract = buildBondContract(terms)
    const coin = { txid: 'aa'.repeat(32), vout: 0 }
    const release = bondEscrow1.release(terms)
    const tx = buildPayoutTx(contract, coin, release)
    expect(tx.version).toBe(3)
    expect(tx.lockTime).toBe(0)
    expect(bytesToHex(tx.getOutput(0).script!)).toBe(bytesToHex(addressScript(partyData(terms.seller).payout)))
    expect(Number(tx.getOutput(0).amount)).toBe(release.seller)
    expect(bytesToHex(tx.getOutput(1).script!)).toBe(bytesToHex(addressScript(partyData(terms.buyer).payout)))
    expect(Number(tx.getOutput(1).amount)).toBe(release.buyer)
    const onlySeller = payoutOutputs(contract, { buyer: 0, seller: contract.total })
    expect(onlySeller).toHaveLength(1)
    expect(Number(onlySeller[0]!.amount)).toBe(contract.total)
    expect(() => payoutOutputs(contract, { buyer: 100, seller: contract.total - 100 })).toThrow(/dust|at least/)
  })

  it('two desks: the operator stops, one trader publishes, both agree, and the payout arrives', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    const { txid } = await onBitcoin(t, bitcoin)
    t.operator.online = false
    await t.buyer.desk.leaveArkade(id, true)
    await tick(t, bitcoin)
    expect((await t.buyer.view()).record.place.kind).toBe('published')
    const deadline = await t.buyer.desk.payoutDeadline(id)
    expect(deadline?.fallbackOpen).toBe(false)
    expect(deadline?.text).toMatch(/Sign the payout before/)
    await t.buyer.desk.release(id)
    await tick(t, bitcoin)
    expect((await t.buyer.view()).record.signedPayout).toMatchObject({ output: txid })
    expect((await t.seller.view()).record.signedPayout).toMatchObject({ output: txid })
    t.now += w.params.exitDelay + 1
    bitcoin.time = t.now
    await tick(t, bitcoin)
    bitcoin.mine()
    await tick(t, bitcoin)
    const spent = [...bitcoin.spends.values()][0]
    expect(spent).toBeTruthy()
    const payout = read(bitcoin.raw.get(spent!)!)
    const terms = (await t.buyer.view()).record.terms!
    const release = bondEscrow1.release(terms)
    expect(payout.version).toBe(3)
    expect(payout.lockTime).toBe(0)
    expect(payout.getInput(0).sequence).toBe(timelockToSequence(buildBondContract(terms).exitDelay))
    expect(bytesToHex(payout.getOutput(0).script!)).toBe(bytesToHex(addressScript(partyData(terms.seller).payout)))
    expect(Number(payout.getOutput(0).amount)).toBe(release.seller)
    expect(bytesToHex(payout.getOutput(1).script!)).toBe(bytesToHex(addressScript(partyData(terms.buyer).payout)))
    expect(Number(payout.getOutput(1).amount)).toBe(release.buyer)
    expect(bytesToHex(payout.getOutput(payout.outputsLength - 1).script!)).toBe(bytesToHex(P2A.script))
    await tick(t, bitcoin)
    expect((await t.buyer.view()).trade.state).toBe('settled')
    expect((await t.buyer.view()).record.place).toMatchObject({ kind: 'settled', allocation: release })
  })

  it('the buyer broadcasts when the seller has no confirmed fee coins', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    t.seller.extra.exit!.fees = {
      ...bitcoin.fees,
      coins: async () => ({ address: 'tb1qfee', balance: 0, confirmed: 0 }),
    }
    t.seller.restart()
    const seller = (await t.seller.store.trade(id))!
    seller.lookAt = 0
    await t.seller.store.saveTrade(seller)
    t.operator.online = false
    await tick(t, bitcoin)
    await t.buyer.desk.release(id)
    await tick(t, bitcoin)
    await tick(t, bitcoin)
    t.now += w.params.exitDelay + 1
    bitcoin.time = t.now
    await tick(t, bitcoin)
    bitcoin.mine()
    await tick(t, bitcoin)
    expect([...bitcoin.spends.values()].length).toBe(1)
    expect((await t.buyer.view()).record.place.kind).toBe('settled')
  })

  it('refuses to publish on Bitcoin before the deadline unless the user confirms', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    await expect(t.buyer.desk.leaveArkade(id)).rejects.toThrow(/operator is gone/)
  })

  it('with no agreement, the fallback arrives after the deadline', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    await t.lock()
    await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    expect([...bitcoin.mempool, ...bitcoin.confirmed.keys()]).not.toContain(read((await t.buyer.view()).record.fallbacks[await lockTxid(t.buyer)]!.onchain).id)
    expect(Object.values((await t.buyer.view()).record.fees).reduce((sum, sats) => sum + sats, 0)).toBe(0)
    expect(bitcoin.rates).toEqual([])
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    await tick(t, bitcoin)
    bitcoin.mine()
    await tick(t, bitcoin)
    const fallback = (await t.buyer.view()).record.fallbacks[await lockTxid(t.buyer)]!.onchain
    expect([...bitcoin.confirmed.keys(), ...bitcoin.mempool]).toContain(read(fallback).id)
    await tick(t, bitcoin)
    expect((await t.buyer.state()) === 'expired' || (await t.buyer.view()).record.place.kind === 'expired').toBe(true)
  })

  it('broadcasts a signed payout before the fallback, also after the deadline', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    await t.buyer.desk.release(id)
    await tick(t, bitcoin)
    await tick(t, bitcoin)
    t.now = DEADLINE + w.params.exitDelay + 1
    bitcoin.time = t.now
    await tick(t, bitcoin)
    bitcoin.mine()
    const fallback = read((await t.buyer.view()).record.fallbacks[await lockTxid(t.buyer)]!.onchain).id
    expect(bitcoin.mempool.has(fallback) || bitcoin.confirmed.has(fallback)).toBe(false)
    expect([...bitcoin.spends.values()].length).toBe(1)
  })

  it('signs a payout only after the contract output is confirmed', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin, false)
    t.operator.online = false
    await tick(t, bitcoin)
    await expect(t.buyer.desk.release(id)).rejects.toThrow(/confirmed/)
    expect((await t.buyer.view()).record.signedPayout).toBeUndefined()
  })

  it('signs one allocation for one output on this device', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    await t.buyer.desk.release(id)
    const record = (await t.buyer.store.trade(id))!
    record.signedPayout = { output: await lockTxid(t.buyer), buyer: 1, seller: 1 }
    await t.buyer.store.saveTrade(record)
    await expect(t.buyer.desk.release(id)).rejects.toThrow(/different payout/)
  })

  it('refuses a change of the terms while the funds are on Bitcoin', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    await expect(t.seller.desk.propose(id, { amend: { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000 } } })).rejects.toThrow(/on Bitcoin/)
  })

  it('shows that the other trader can complete the fallback after the last safe time', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    const { txid } = await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    const seen = await bitcoin.getTxStatus(txid)
    const fallback = (await t.buyer.view()).record.fallbacks[txid]!
    const before = await lastSafeTime(fallback, seen as { blockHeight: number; blockTime: number }, bitcoin)
    expect(before.fallbackOpen).toBe(false)
    t.now = (before.at ?? DEADLINE) + 1
    bitcoin.time = t.now
    const after = await t.buyer.desk.payoutDeadline(id)
    expect(after?.fallbackOpen).toBe(true)
    expect(after?.text).toMatch(/fallback now/)
  })

  it('the last safe time comes from the terms, also without this device\'s fallback signatures', async () => {
    const t = new Table(w)
    const bitcoin = new TestBitcoin(t.now)
    const id = await t.lock()
    await onBitcoin(t, bitcoin)
    t.operator.online = false
    await tick(t, bitcoin)
    const record = (await t.buyer.store.trade(id))!
    record.fallbacks = {}
    await t.buyer.store.saveTrade(record)
    const deadline = await t.buyer.desk.payoutDeadline(id)
    expect(deadline).not.toBeNull()
    expect(deadline?.text).toMatch(/Sign the payout before/)
  })
})
