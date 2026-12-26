import { RestIndexerProvider, getAllNormalizedVtxos, isVtxoSpent } from '@arkade-os/sdk'
import type { IndexerProvider, VirtualCoin } from '@arkade-os/sdk'
import { operatorUrlFor } from '../protocol/constants'
import { diagLog } from '../lib/diagLog'
import type { ManagedArkWallet } from './wallet'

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
 * One-sided sends into a MAD escrow trap funds with no refund if the counterparty ghosts.
 * Live funding must use the atomic 2-input transaction in `src/ark/funding.ts`.
 */
export async function fundMadEscrow(
  _wallet: ManagedArkWallet,
  _escrowAddress: string,
  _amountSats: number,
): Promise<string> {
  throw new Error(
    'One-sided escrow sends are refused. Both buyer and seller must sign the atomic 2-of-2 funding transaction before any sats lock.',
  )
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
