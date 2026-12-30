/**
 * Watches the Bitcoin side of v0.3 trades while the traders' apps are closed (bond-escrow-arkade/1, section 8.3).
 *
 * An app sends one outpoint. The watcher gets the path from the operator and checks it against Bitcoin, so it trusts
 * nothing that the app says. It has no trader keys. It can only publish transactions that both traders signed, and pay
 * their miner fees.
 */
import type { OnchainProvider } from '@arkade-os/sdk'
import { bondScript, type BondScriptTerms } from '../../src/ark/bondEscrow1/contract'
import { DEFENSE_FEE_SHARE, FeeTooLow, defendExit, exitIsOver, planFromCopy, saveExit, scriptsOf, type Bitcoin, type ExitPlan, type ExitStep, type FeeOptions, type FeeWallet } from '../../src/ark/bondEscrow1/exit'
import type { Outpoint } from '../../src/ark/bondEscrow1/transactions'
import { bytesToHex } from '../../src/lib/bytes'

export interface Watched {
  plan: ExitPlan
  /** Unix seconds. After this, the watch ends as soon as Bitcoin shows that nothing can come back. */
  until: number
  /** Sats for each step, by transaction id. */
  paid: Record<string, number>
  /** The last complete check. */
  checkedAt: number
  /** The step that waits for a block, and the fee rate that this device gave it. */
  waiting?: { txid: string; since: number; rate: number }
  /** Bitcoin refused a fee for this transaction, so its next one pays at least `rate`. */
  floor?: { txid: string; rate: number; since: number }
  /** The last alert, so that each one goes out one time. */
  told?: string
}

export interface Spend {
  at: number
  sats: number
}

export interface Store {
  trades: Map<string, Watched>
  spends: Spend[]
  /** Both must be on disk when they return. */
  saveTrade(id: string, trade: Watched | null): void
  saveSpends(spends: Spend[]): void
}

export interface Limits {
  /** Seconds between two checks of one trade. */
  interval: number
  /** The most sats for miner fees in 24 hours, for all trades together. */
  dayFees: number
  minValue: number
  maxTrades: number
  /** The most transactions between the batch and the output. */
  maxPath: number
  /** Below this, the fee wallet needs more coins. Above `walletHigh`, it has more than it needs. */
  walletLow: number
  walletHigh: number
}

/** The terms of an open contract output. The operator key is one of the pinned keys. */
export type Terms = Omit<BondScriptTerms, 'operator'>

export type Source = Parameters<typeof saveExit>[0]
export type FullBitcoin = Bitcoin & Pick<OnchainProvider, 'getRawTransaction'>
export type Wallet = Pick<FeeWallet, 'bumpAnchor'> & { getBalance(): Promise<number> }

export interface Parts {
  store: Store
  source: Source
  bitcoin: FullBitcoin
  wallet: Wallet
  limits: Limits
  /** The pinned operator keys of this network. */
  operators: string[]
  tell: (text: string) => void
  clock?: () => number
}

/** A reason that the app can show. */
export class Refused extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const DAY = 86_400
const RETRY = 300
/** The operator reports the expiry. Watch at least this long, so that a false early expiry does not end the watch. */
const MIN_WATCH = 35 * DAY
/** After this time without a block for a step, pay a higher fee. */
const SLOW = 3_600
const RAISE = 1.5

export const tradeId = ({ txid, vout }: Outpoint) => `${txid}-${vout}`

export class Watcher {
  private readonly parts: Parts
  private readonly clock: () => number
  private readonly next = new Map<string, number>()
  /** Transactions that Bitcoin did not know in this round. Many trades share a part of their history. */
  private readonly absent = new Map<string, unknown>()
  private balance: number | null = null
  private tickAt = 0
  private toldWallet = ''

  constructor(parts: Parts) {
    this.parts = parts
    this.clock = parts.clock ?? (() => Math.floor(Date.now() / 1000))
  }

  /** Start to watch an output. It is safe to repeat. An older output of the same trade stays: a new request never weakens an old one. */
  async add(tip: Outpoint, terms?: Terms): Promise<{ until: number }> {
    const { store, source, bitcoin, limits } = this.parts
    const id = tradeId(tip)
    const known = store.trades.get(id)
    if (known) return { until: known.until }
    if (store.trades.size >= limits.maxTrades) throw new Refused(503, 'The watcher is full')
    let expires = 0
    const recorder: Source = {
      getVirtualTxs: (...args) => source.getVirtualTxs(...args),
      getVtxoChain: async (...args) => {
        const answer = await source.getVtxoChain(...args)
        for (const { expiresAt } of answer.chain) expires = Math.max(expires, Number(expiresAt) || 0)
        return answer
      },
    }
    const copy = await saveExit(recorder, tip, bitcoin)
    if (copy.txs.length > limits.maxPath) throw new Refused(400, 'The history of this coin is too long')
    this.assertTrade(copy, terms)
    const plan = planFromCopy(copy)
    if (!(plan.value >= limits.minValue)) throw new Refused(400, `The watcher needs a trade of ${limits.minValue} sats or more`)
    const now = this.clock()
    const until = Math.max(expires, now + MIN_WATCH)
    // Check at once: an attack can already be in progress.
    store.saveTrade(id, { plan, until, paid: {}, checkedAt: now })
    this.next.set(id, now)
    return { until }
  }

  /** Check each trade that is due, one after the other, because they share one fee wallet. Call it each minute. */
  async tick(): Promise<void> {
    const { store, wallet } = this.parts
    this.absent.clear()
    for (const [id, trade] of [...store.trades]) {
      const now = this.clock()
      if ((this.next.get(id) ?? 0) > now) continue
      // An error is not a proof that the trade is over, so the check continues.
      if (now > trade.until && (await exitIsOver(trade.plan.copy, this.cached()).catch(() => false))) {
        store.saveTrade(id, null)
        this.next.delete(id)
        continue
      }
      this.next.set(id, now + (await this.check(id, trade)))
    }
    this.balance = await wallet.getBalance().catch(() => null)
    this.tellWallet()
    this.tickAt = this.clock()
  }

  health() {
    const { store, limits } = this.parts
    const now = this.clock()
    const late = [...store.trades.values()].filter(({ checkedAt }) => now - checkedAt > 2 * limits.interval).length
    const wallet = this.balance === null ? 'unknown' : this.balance < limits.walletLow ? 'low' : 'ok'
    return { ok: now - this.tickAt < RETRY && late === 0 && wallet === 'ok', trades: store.trades.size, late, wallet, checkedAt: this.tickAt }
  }

  /** Watch only outputs of this contract: the open output, or a transaction that amended or settled it. */
  private assertTrade(copy: ExitPlan['copy'], terms?: Terms) {
    if (!terms) throw new Refused(400, 'The watcher needs the contract terms')
    const scripts = scriptsOf(copy)
    if (this.parts.operators.some((operator) => scripts.includes(bytesToHex(bondScript({ ...terms, operator }).script.pkScript)))) return
    throw new Refused(400, 'The output does not have these contract terms')
  }

  /** Returns the seconds until the next check. */
  private async check(id: string, trade: Watched): Promise<number> {
    const { store, limits } = this.parts
    try {
      const step = await this.defend(id, trade)
      trade.checkedAt = this.clock()
      this.tellStep(id, trade, step)
      store.saveTrade(id, trade)
      return step.kind === 'published' || step.kind === 'waiting' ? 0 : step.kind === 'costly' ? RETRY : limits.interval
    } catch (error) {
      if (error instanceof FeeTooLow) {
        this.tellOnce(id, trade, `(${trade.plan.value} sats) needs attention: Bitcoin refused the fee of a protection step. The watcher raises it up to the limit.`)
        store.saveTrade(id, trade)
        return RETRY
      }
      const message = error instanceof Error ? error.message : String(error)
      // One short network fault is normal. A trade in progress, or a long fault, is not.
      if (trade.waiting || this.clock() - trade.checkedAt > 2 * limits.interval) this.tellOnce(id, trade, `cannot be checked: ${message}`)
      store.saveTrade(id, trade)
      return Math.min(RETRY, limits.interval)
    }
  }

  private async defend(id: string, trade: Watched): Promise<ExitStep> {
    const bitcoin = this.cached()
    let used = 0
    const fees: FeeWallet = {
      bumpAnchor: (hex, rate) => {
        used = rate
        return this.parts.wallet.bumpAnchor(hex, rate)
      },
      paid: {
        load: async () => ({ ...trade.paid }),
        save: async (paid) => this.pay(id, trade, paid),
      },
    }
    const maxFee = this.maxFee(trade)
    const now = this.clock()
    /**
     * A refusal must raise the rate. An attacker can send our next transaction first, with a large fee transaction that
     * pays just less than what confirms. Bitcoin then takes ours only if it pays more in total.
     */
    const attempt = async (options: FeeOptions): Promise<ExitStep> => {
      const { floor } = trade
      try {
        // After one day at its limit, this step can also use the money of the later steps. Without it, they never start.
        const result = await defendExit(trade.plan, bitcoin, fees, { maxFee, ...options, ...(floor ? { floor: { ...floor, last: now - floor.since >= DAY } } : {}) })
        if (result.kind === 'published') delete trade.floor
        return result
      } catch (error) {
        if (error instanceof FeeTooLow) {
          const { txid, rate, needed } = error
          trade.floor = { txid, rate: Math.max(needed ?? 0, rate * RAISE), since: floor?.txid === txid ? floor.since : now }
          // Try again soon, and not after one more hour.
          if (trade.waiting) trade.waiting.since = now - SLOW + RETRY
        }
        throw error
      }
    }
    let step = await attempt({})
    if (step.kind === 'waiting') {
      const { txid } = step
      if (trade.waiting?.txid !== txid) trade.waiting = { txid, since: now, rate: 0 }
      if (now - trade.waiting.since >= SLOW) {
        const rate = Math.max((await this.parts.bitcoin.getFeeRate()) ?? 1, trade.waiting.rate * RAISE)
        trade.waiting.since = now
        step = await attempt({ rate, replace: true })
      }
    }
    if (step.kind === 'published') trade.waiting = { txid: step.txid, since: now, rate: used }
    else if (step.kind !== 'waiting' && step.kind !== 'costly') delete trade.waiting
    return step
  }

  /** A share of the trade value, but never more than what remains for this day. */
  private maxFee(trade: Watched): number {
    const spent = Object.values(trade.paid).reduce((sum, sats) => sum + sats, 0)
    const today = this.recent().reduce((sum, { sats }) => sum + sats, 0)
    return Math.min(trade.plan.value * DEFENSE_FEE_SHARE, spent + Math.max(0, this.parts.limits.dayFees - today))
  }

  private recent = () => this.parts.store.spends.filter(({ at }) => at > this.clock() - DAY)

  /** A refused fee comes back in the same second, so both sums belong to one entry. */
  private addSpend(sats: number) {
    const at = this.clock()
    const others = this.recent().filter((spend) => spend.at !== at)
    const sum = this.recent().filter((spend) => spend.at === at).reduce((all, spend) => all + spend.sats, sats)
    this.parts.store.saveSpends(sum === 0 ? others : [...others, { at, sats: sum }])
  }

  private pay(id: string, trade: Watched, paid: Record<string, number>) {
    const total = (all: Record<string, number>) => Object.values(all).reduce((sum, sats) => sum + sats, 0)
    const sats = total(paid) - total(trade.paid)
    // The day limit first: after a stop between the two, it is too high and never too low.
    if (sats !== 0) this.addSpend(sats)
    trade.paid = paid
    this.parts.store.saveTrade(id, trade)
  }

  private cached(): Bitcoin {
    const { bitcoin } = this.parts
    const absent = this.absent
    return {
      getTxStatus: async (txid) => {
        if (absent.has(txid)) throw absent.get(txid)
        try {
          return await bitcoin.getTxStatus(txid)
        } catch (error) {
          if ((error as { status?: number }).status === 404) absent.set(txid, error)
          throw error
        }
      },
      broadcastTransaction: (...txs) => {
        absent.clear()
        return bitcoin.broadcastTransaction(...txs)
      },
      getTxOutspends: (txid) => bitcoin.getTxOutspends(txid),
      getChainTip: () => bitcoin.getChainTip(),
      getMedianTimePast: async (height) => bitcoin.getMedianTimePast?.(height),
      getFeeRate: () => bitcoin.getFeeRate(),
    } as Bitcoin
  }

  private tellStep(id: string, trade: Watched, step: ExitStep) {
    const sats = `${trade.plan.value} sats`
    if (step.kind === 'published') this.tellOnce(id, trade, `(${sats}): an older transaction is on Bitcoin. The watcher sent ${step.txid} to protect the funds.`)
    if (step.kind === 'costly') this.tellOnce(id, trade, `(${sats}) needs help: the protection costs ${step.sats} sats, more than the limit allows.`)
    if (step.kind === 'lost') this.tellOnce(id, trade, `(${sats}) is lost: a different transaction spent the output${step.txid ? `: ${step.txid}` : ''}.`)
    if (step.kind === 'done') this.tellOnce(id, trade, `(${sats}) is safe on Bitcoin.`)
    if (step.kind === 'quiet') delete trade.told
  }

  private tellOnce(id: string, trade: Watched, text: string) {
    if (trade.told === text) return
    trade.told = text
    this.parts.tell(`Trade ${id} ${text}`)
  }

  private tellWallet() {
    const { walletLow, walletHigh } = this.parts.limits
    if (this.balance === null) return
    const state = this.balance < walletLow ? 'low' : this.balance > walletHigh ? 'high' : ''
    if (state && state !== this.toldWallet) {
      this.parts.tell(state === 'low'
        ? `The fee wallet has ${this.balance} sats. Add coins: it needs at least ${walletLow}.`
        : `The fee wallet has ${this.balance} sats, more than the limit of ${walletHigh}. Withdraw the rest.`)
    }
    this.toldWallet = state
  }
}
