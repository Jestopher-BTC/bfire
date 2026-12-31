/**
 * A small Bitcoin wallet for miner fees. The key comes from the wallet seed, and is not a trading key.
 * `bumpAnchor` uses confirmed coins only, as the SDK `OnchainWallet` does.
 */
import { OnchainWallet, SingleKey, type OnchainProvider } from '@arkade-os/sdk'
import type { BondNetwork } from '../../ark/bondEscrow1/terms'
import type { KeyRing } from './keys'
import { FEE_KEY_NAME } from './keys'

export interface FeeCoins {
  address: string
  /** Confirmed plus unconfirmed sats. */
  balance: number
  /** Sats that `bumpAnchor` can spend. */
  confirmed: number
}

export class AppFeeWallet {
  readonly address: string
  private readonly wallet: OnchainWallet
  private readonly bitcoin: OnchainProvider

  private constructor(wallet: OnchainWallet, bitcoin: OnchainProvider) {
    this.wallet = wallet
    this.bitcoin = bitcoin
    this.address = wallet.address
  }

  static async open(keys: KeyRing, network: BondNetwork, bitcoin: OnchainProvider): Promise<AppFeeWallet> {
    const wallet = await OnchainWallet.create(SingleKey.fromHex(keys.secretHex(FEE_KEY_NAME)), network, bitcoin)
    return new AppFeeWallet(wallet, bitcoin)
  }

  bumpAnchor = (parentHex: string, feeRate: number) => this.wallet.bumpAnchor(parentHex, feeRate)

  async coins(): Promise<FeeCoins> {
    const coins = await this.wallet.getCoins()
    return {
      address: this.address,
      balance: coins.reduce((sum, { value }) => sum + value, 0),
      confirmed: coins.filter(({ status }) => status.confirmed).reduce((sum, { value }) => sum + value, 0),
    }
  }

  /**
   * Send every coin to `address`. The caller must be a user action. The automatic part never calls this.
   * The fee is the same estimate as the watcher withdraw.
   */
  async sendAll(address: string): Promise<string> {
    const coins = await this.wallet.getCoins()
    const total = coins.reduce((sum, { value }) => sum + value, 0)
    const rate = Math.max(1, (await this.bitcoin.getFeeRate()) ?? 1)
    const amount = total - Math.ceil(rate * (60 + 58 * coins.length))
    if (!(amount > 0)) throw new Error('The fee wallet cannot send these coins')
    return this.wallet.send({ address, amount, feeRate: rate })
  }
}

/** Opens the fee wallet on first use, so `browserDesk` can stay synchronous. */
export function lazyFeeWallet(keys: KeyRing, network: BondNetwork, bitcoin: OnchainProvider) {
  let opened: Promise<AppFeeWallet> | undefined
  const wallet = () => (opened ??= AppFeeWallet.open(keys, network, bitcoin))
  return {
    bumpAnchor: async (parentHex: string, feeRate: number) => (await wallet()).bumpAnchor(parentHex, feeRate),
    coins: async () => (await wallet()).coins(),
    sendAll: async (address: string) => (await wallet()).sendAll(address),
    address: async () => (await wallet()).address,
  }
}
