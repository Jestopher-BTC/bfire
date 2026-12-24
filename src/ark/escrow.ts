import { RestIndexerProvider, getAllNormalizedVtxos, isVtxoSpent } from '@arkade-os/sdk'
import type { IndexerProvider, VirtualCoin } from '@arkade-os/sdk'
import { operatorUrlFor } from '../protocol/constants'
import { diagLog } from '../lib/diagLog'
import type { ManagedArkWallet } from './wallet'
import { validateArkadeSend } from './wallet'

export interface EscrowBalance {
  availableSats: number
  vtxoCount: number
}

/** Sum unspent virtual outputs. Spent or swept coins are excluded. */
export function sumUnspentVtxoSats(vtxos: Array<Pick<VirtualCoin, 'value'> & Partial<VirtualCoin>>): number {
  return vtxos.reduce((total, vtxo) => {
    if (isVtxoSpent(vtxo as VirtualCoin) || vtxo.isSwept) return total
    return total + vtxo.value
  }, 0)
}

/**
 * Fund a MAD escrow address from the live wallet.
 * Spending that 2-of-2 escrow still needs two-device co-signing, which is follow-up work.
 */
export async function fundMadEscrow(
  wallet: ManagedArkWallet,
  escrowAddress: string,
  amountSats: number,
): Promise<string> {
  try {
    validateArkadeSend({ address: escrowAddress, amount: amountSats }, wallet.network)
    const txid = await wallet.send({ address: escrowAddress, amount: amountSats })
    diagLog('arkade', 'escrow-fund', { amountSats, txid })
    return txid
  } catch (error) {
    diagLog(
      'arkade',
      'escrow-fund',
      { amountSats, error: error instanceof Error ? error.message : 'Escrow fund failed' },
      'error',
    )
    throw error
  }
}

/**
 * Read the live funded virtual-output balance for a MAD escrow script.
 * `escrowScript` is the contract `pkScript` hex returned by the shared MAD builder.
 */
export async function getEscrowBalance(
  escrowScript: string,
  operatorUrl: string = operatorUrlFor(),
  indexer: Pick<IndexerProvider, 'getVtxos'> = new RestIndexerProvider(operatorUrl),
): Promise<EscrowBalance> {
  try {
    const vtxos = await getAllNormalizedVtxos(indexer, [escrowScript])
    const unspent = vtxos.filter((vtxo) => !isVtxoSpent(vtxo) && !vtxo.isSwept)
    const balance = {
      availableSats: sumUnspentVtxoSats(unspent),
      vtxoCount: unspent.length,
    }
    diagLog('arkade', 'escrow-balance', {
      availableSats: balance.availableSats,
      vtxoCount: balance.vtxoCount,
    })
    return balance
  } catch (error) {
    diagLog(
      'arkade',
      'escrow-balance',
      { error: error instanceof Error ? error.message : 'Escrow balance failed' },
      'error',
    )
    throw error
  }
}
