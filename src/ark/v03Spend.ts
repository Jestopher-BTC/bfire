import type { IWallet, Recipient, SendParams } from '@arkade-os/sdk'
import { dustAmountFromOperator } from '../protocol/constants'
import { fundingCoinFromVtxo, selectCoveringCoins } from './funding'
import { coinsFreeForWallet, ensureReservedCoinsReady, reservedV03Coins } from './v03Reserved'

type SpendWallet = Pick<IWallet, 'send' | 'getVtxos' | 'getOperatorInfo'>

function amountOf(recipients: Recipient[]): number {
  return recipients.reduce((sum, item) => sum + Number(item.amount ?? 0), 0)
}

/**
 * Spend wallet coins without touching v0.3 reserved coins.
 * When nothing is reserved, the wallet call is the same as today.
 */
export async function sendSpendable(wallet: SpendWallet, ...args: Parameters<IWallet['send']>): Promise<string> {
  await ensureReservedCoinsReady()
  if (reservedV03Coins().size === 0) return wallet.send(...args)
  const first = args[0]
  const params: SendParams = first && typeof first === 'object' && 'recipients' in first
    ? { ...(first as SendParams) }
    : { recipients: args as [Recipient, ...Recipient[]] }
  const named = params.selectedVtxos
  const pool = coinsFreeForWallet(named ?? await wallet.getVtxos())
  const dust = dustAmountFromOperator(await wallet.getOperatorInfo())
  const picked = selectCoveringCoins(pool.map(fundingCoinFromVtxo), amountOf(params.recipients), dust)
  const keys = new Set(picked.map((coin) => `${coin.txid}:${coin.vout}`))
  return wallet.send({
    ...params,
    selectedVtxos: pool.filter((vtxo) => keys.has(`${vtxo.txid}:${vtxo.vout}`)),
  })
}

/** Lightning swaps and sweeps spend through this view of the wallet. */
export function walletSpendableView(wallet: IWallet): IWallet {
  return new Proxy(wallet, {
    get(target, prop, receiver) {
      if (prop === 'getVtxos') {
        return async (filter?: Parameters<IWallet['getVtxos']>[0]) => {
          await ensureReservedCoinsReady()
          return coinsFreeForWallet(await target.getVtxos(filter))
        }
      }
      if (prop === 'send') {
        return (...args: Parameters<IWallet['send']>) => sendSpendable(target, ...args)
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
