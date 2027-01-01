import { RestOperatorProvider, SingleKey, Wallet } from '@arkade-os/sdk'
import { exitDelayFromOperator } from './madVtxo'
import type { ArkTransaction, IncomingFunds, WalletBalance } from '@arkade-os/sdk'
import {
  ARKADE_NETWORK,
  addressPrefixFor,
  minSendAmountFor,
  operatorUrlFor,
  type ArkadeNetworkName,
} from '../protocol/constants'
import { diagLog } from '../lib/diagLog'
import { sendSpendable } from './v03Spend'

export interface ArkWalletStatus {
  connected: boolean
  network: string
  operator: string
  address?: string
  boardingAddress?: string
  balanceSats?: number
  boardingSats?: number
  boardingConfirmedSats?: number
  boardingUnconfirmedSats?: number
  recoverableSats?: number
  unrolledSats?: number
  vtxoCount?: number
  expiringVtxoCount?: number
  expiringSats?: number
  serverPubkey?: string
  exitDelay?: string
  error?: string
}

export interface ArkSendInput {
  address: string
  amount: number
}

export interface ManagedArkWallet {
  readonly wallet: Wallet
  readonly network: ArkadeNetworkName
  readonly operatorUrl: string
  getAddress(): Promise<string>
  getBoardingAddress(): Promise<string>
  getBalance(): Promise<WalletBalance>
  /** SDK wallet history: boarding, Arkade sends/receives, batch renewals, exits. */
  getTransactionHistory(): Promise<ArkTransaction[]>
  send(input: ArkSendInput): Promise<string>
  settleBoarding(): Promise<string>
  renewExpiringVtxos(): Promise<string>
  /** Swap coins that expire before `unixSec` for fresh ones. */
  renewCoinsExpiringBefore(unixSec: number): Promise<string>
  recoverVtxos(): Promise<string>
  notifyIncomingFunds(callback: (funds: IncomingFunds) => void): Promise<() => void>
  refresh(): Promise<ArkWalletStatus>
  dispose(): Promise<void>
}

/** Primary spendable balance is `available`, the amount `send` can spend now. */
export function availableBalanceSats(balance: Pick<WalletBalance, 'available'>): number {
  return balance.available
}

export function validateArkadeSend(
  input: ArkSendInput,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): void {
  const address = input.address.trim()
  const prefix = addressPrefixFor(network)
  if (!address.startsWith(prefix)) {
    throw new Error(`Destination must start with ${prefix} on ${network}.`)
  }
  if (!Number.isInteger(input.amount) || input.amount <= 0) {
    throw new Error('Amount must be a positive whole number of sats.')
  }
  const minimum = minSendAmountFor(network)
  if (input.amount < minimum) {
    throw new Error(`Amount must be at least ${minimum} sats on ${network}.`)
  }
}

export async function probeOperator(): Promise<ArkWalletStatus> {
  const operator = operatorUrlFor()
  try {
    const info = await new RestOperatorProvider(operator).getInfo()
    const delay = exitDelayFromOperator(info)
    return {
      connected: true,
      network: info.network,
      operator,
      serverPubkey: info.signerPubkey,
      exitDelay: `${delay.value} ${delay.type}`,
    }
  } catch (error) {
    return {
      connected: false,
      network: ARKADE_NETWORK,
      operator,
      error: error instanceof Error ? error.message : 'Operator unreachable',
    }
  }
}

async function snapshotFromWallet(wallet: Wallet, operatorUrl: string): Promise<ArkWalletStatus> {
  const [address, boardingAddress, balance, info, vtxos] = await Promise.all([
    wallet.getAddress(),
    wallet.getBoardingAddress(),
    wallet.getBalance(),
    wallet.getOperatorInfo(),
    wallet.getVtxos().catch(() => []),
  ])
  let expiringVtxoCount = 0
  let expiringSats = 0
  try {
    const manager = await wallet.getVtxoManager()
    const expiring = await manager.getExpiringVtxos()
    expiringVtxoCount = expiring.length
    expiringSats = expiring.reduce((total, vtxo) => total + vtxo.value, 0)
  } catch {
    // Diagnostics stay best-effort if the manager is unavailable.
  }
  const delay = exitDelayFromOperator(info)
  return {
    connected: true,
    network: info.network,
    operator: operatorUrl,
    address,
    boardingAddress,
    balanceSats: availableBalanceSats(balance),
    boardingSats: balance.boarding.total,
    boardingConfirmedSats: balance.boarding.confirmed,
    boardingUnconfirmedSats: balance.boarding.unconfirmed,
    recoverableSats: balance.recoverable,
    unrolledSats: balance.unrolled,
    vtxoCount: vtxos.length,
    expiringVtxoCount,
    expiringSats,
    serverPubkey: info.signerPubkey,
    exitDelay: `${delay.value} ${delay.type}`,
  }
}

export async function openArkWallet(
  arkSecretHex: string,
  network: ArkadeNetworkName = ARKADE_NETWORK,
): Promise<ManagedArkWallet> {
  const operatorUrl = operatorUrlFor(network)
  try {
    const identity = SingleKey.fromHex(arkSecretHex)
    const wallet = await Wallet.create({
      identity,
      service: { operatorUrl },
    })
    try {
      await wallet.finalizePendingTxs()
    } catch {
      // Startup recovery is best-effort; a later send or refresh can retry.
    }

    diagLog('arkade', 'wallet-init', { network, operatorUrl, ok: true })

    return {
      wallet,
      network,
      operatorUrl,
      getAddress: () => wallet.getAddress(),
      getBoardingAddress: () => wallet.getBoardingAddress(),
      getBalance: () => wallet.getBalance(),
      getTransactionHistory: () => wallet.getTransactionHistory(),
      async send(input) {
        try {
          validateArkadeSend(input, network)
          const txid = await sendSpendable(wallet, { address: input.address.trim(), amount: input.amount })
          diagLog('arkade', 'send', { amountSats: input.amount, txid })
          return txid
        } catch (error) {
          diagLog(
            'arkade',
            'send',
            {
              amountSats: input.amount,
              error: error instanceof Error ? error.message : 'Send failed',
            },
            'error',
          )
          throw error
        }
      },
      async settleBoarding() {
        // settle() and renewCoinsExpiringBefore skip coinsFreeForWallet: they only move coins inside this wallet.
        const txid = await wallet.settle()
        diagLog('arkade', 'boarding-settle', { txid })
        return txid
      },
      async renewExpiringVtxos() {
        const manager = await wallet.getVtxoManager()
        const txid = await manager.renewVtxos()
        diagLog('arkade', 'vtxo-renew', { txid })
        return txid
      },
      async renewCoinsExpiringBefore(unixSec) {
        // Same-wallet move: coinsFreeForWallet is not applied. A v0.3 lock can wait, and no funds leave.
        const manager = await wallet.getVtxoManager()
        const thresholdSeconds = Math.max(60, Math.ceil(unixSec - Date.now() / 1000))
        const txid = await manager.renewVtxos(undefined, { thresholdSeconds })
        diagLog('arkade', 'vtxo-renew', { txid, thresholdSeconds })
        return txid
      },
      async recoverVtxos() {
        const manager = await wallet.getVtxoManager()
        const txid = await manager.recoverVtxos()
        diagLog('arkade', 'vtxo-recover', { txid })
        return txid
      },
      notifyIncomingFunds: (callback) => wallet.notifyIncomingFunds(callback),
      async refresh() {
        const status = await snapshotFromWallet(wallet, operatorUrl)
        diagLog('arkade', 'balance-refresh', { availableSats: status.balanceSats ?? 0 })
        return status
      },
      dispose: () => wallet.dispose(),
    }
  } catch (error) {
    diagLog(
      'arkade',
      'wallet-init',
      {
        network,
        operatorUrl,
        ok: false,
        error: error instanceof Error ? error.message : 'Wallet open failed',
      },
      'error',
    )
    throw error
  }
}

/** @deprecated Use {@link openArkWallet}. Kept so developer probes still compile during the transition. */
export async function openEphemeralArkWallet(arkSecretHex: string): Promise<ArkWalletStatus> {
  let managed: ManagedArkWallet | null = null
  try {
    managed = await openArkWallet(arkSecretHex)
    return await managed.refresh()
  } catch (error) {
    const probe = await probeOperator()
    return {
      ...probe,
      error: error instanceof Error ? error.message : 'Wallet open failed',
    }
  } finally {
    await managed?.dispose()
  }
}

let activeWallet: ManagedArkWallet | null = null
let activeSecret: string | null = null
let opening: Promise<ManagedArkWallet> | null = null

export function getActiveArkWallet(): ManagedArkWallet | null {
  return activeWallet
}

export async function ensureArkWallet(arkSecretHex: string): Promise<ManagedArkWallet> {
  if (activeWallet && activeSecret === arkSecretHex) return activeWallet
  if (opening) {
    const pending = await opening
    if (activeWallet && activeSecret === arkSecretHex) return pending
  }
  opening = (async () => {
    await disposeArkWallet()
    const next = await openArkWallet(arkSecretHex)
    activeWallet = next
    activeSecret = arkSecretHex
    return next
  })()
  try {
    return await opening
  } finally {
    opening = null
  }
}

export async function disposeArkWallet(): Promise<void> {
  const current = activeWallet
  activeWallet = null
  activeSecret = null
  if (current) await current.dispose()
}
