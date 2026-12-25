import type { IWallet } from '@arkade-os/sdk'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'
import { ARKADE_NETWORK, type ArkadeNetworkName } from '../protocol/constants'
import { arkadeRuntimeConfig, type ArkadeRuntimeMode } from './config'

export type SwapAdapterMode = 'live' | 'mock'

export interface LightningReceiveRequest {
  invoice: string
  amountSats: number
  mode: SwapAdapterMode
}

export interface LightningPayResult {
  txid: string
  mode: SwapAdapterMode
}

export interface SwapAdapter {
  readonly mode: SwapAdapterMode
  readonly network: ArkadeNetworkName
  receiveLightning(amountSats: number): Promise<LightningReceiveRequest>
  payLightning(invoiceOrLud16: string, amountSats?: number): Promise<LightningPayResult>
  dispose(): Promise<void>
}

interface LiveSwapClient {
  ready: Promise<void>
  receive(options: { via: 'lightning'; amount: bigint }): Promise<{ artifact?: { bolt11?: string } }>
  pay(destination: string, options?: { maxFee?: { amount: bigint; asset: unknown } }): Promise<{
    kind: string
    txid?: string
    swap?: { id: string }
  }>
  markets(): Promise<Array<{ pair?: string; solver?: string }>>
  quote(input: { via: 'lightning'; amount: bigint }): Promise<{ fee?: { amount?: bigint }; expiresAt?: number }>
  stop(): Promise<void>
}

/** Documented mainnet Lightning solver card. The public registry does not list this solver yet. */
export const MAINNET_LIGHTNING_CARD = {
  version: 0,
  name: 'beta-solver',
  discovery_pubkey: '66422c952f8dcb96e4d0c3f049cd1e265b8461b916d9913c65c2494b64b4e3ce',
  transports: {
    nostr: {
      relays: ['wss://nostr.arkade.sh'],
    },
  },
  markets: [
    {
      base_asset: { id: 'arkade:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      quote_asset: { id: 'bolt11:bitcoin/slip44:0', name: 'Bitcoin', ticker: 'BTC', decimals: 8 },
      fee_bps: 35,
      min_base_amount: '335',
      max_base_amount: '400000',
      min_quote_amount: '335',
      max_quote_amount: '400000',
    },
  ],
  sig: 'b58e03f81b9533b9c76c16d170d7b092b9c67da77a5361c19b447e8f56086302667a49a620aa42beeeb6646c19de41744711b5561015a153a7feaaf9976e1912',
}

export function swapDiscoveryFor(network: ArkadeNetworkName) {
  if (network === 'bitcoin') {
    return { localCards: [{ card: MAINNET_LIGHTNING_CARD, network: 'bitcoin' as const }] }
  }
  return undefined
}

export async function invoiceFromLightningAddress(lud16: string, amountSats: number): Promise<string> {
  const address = normalizeLightningAddress(lud16)
  if (!isLightningAddress(address)) throw new Error('Not a Lightning Address')
  const [name, domain] = address.split('@')
  const metaResponse = await fetch(`https://${domain}/.well-known/lnurlp/${name}`)
  if (!metaResponse.ok) throw new Error(`Lightning Address lookup failed (${metaResponse.status})`)
  const meta = (await metaResponse.json()) as { callback?: string; minSendable?: number; maxSendable?: number }
  if (!meta.callback) throw new Error('Lightning Address did not return a callback')
  const msats = amountSats * 1000
  if (meta.minSendable && msats < meta.minSendable) throw new Error('Amount is below the Lightning Address minimum')
  if (meta.maxSendable && msats > meta.maxSendable) throw new Error('Amount is above the Lightning Address maximum')
  const callback = new URL(meta.callback)
  callback.searchParams.set('amount', String(msats))
  const invoiceResponse = await fetch(callback)
  if (!invoiceResponse.ok) throw new Error(`Lightning Address invoice request failed (${invoiceResponse.status})`)
  const invoice = (await invoiceResponse.json()) as { pr?: string }
  if (!invoice.pr) throw new Error('Lightning Address did not return a BOLT11 invoice')
  return invoice.pr
}

function mockAdapter(network: ArkadeNetworkName): SwapAdapter {
  return {
    mode: 'mock',
    network,
    async receiveLightning(amountSats) {
      return {
        invoice: `lnbcrt${amountSats}n1bfiredemomockinvoice`,
        amountSats,
        mode: 'mock',
      }
    },
    async payLightning() {
      return { txid: `mock-swap-${Date.now()}`, mode: 'mock' }
    },
    async dispose() {},
  }
}

async function liveAdapter(input: {
  wallet: IWallet
  network: ArkadeNetworkName
}): Promise<SwapAdapter> {
  const swap = await import('@arkade-os/swap')
  const repository =
    typeof indexedDB === 'undefined'
      ? new swap.InMemoryAssetSwapRepository()
      : new swap.IndexedDbAssetSwapRepository()
  const client = swap.createSwapClient({
    wallet: input.wallet,
    repository,
    discovery: swapDiscoveryFor(input.network),
  }) as unknown as LiveSwapClient
  await client.ready

  return {
    mode: 'live',
    network: input.network,
    async receiveLightning(amountSats) {
      const request = await client.receive({ via: 'lightning', amount: BigInt(amountSats) })
      const invoice = request.artifact?.bolt11
      if (!invoice) throw new Error('Swap client did not return a Lightning invoice')
      return { invoice, amountSats, mode: 'live' }
    },
    async payLightning(invoiceOrLud16, amountSats) {
      const destination = isLightningAddress(invoiceOrLud16)
        ? await invoiceFromLightningAddress(invoiceOrLud16, amountSats ?? 0)
        : invoiceOrLud16
      const swap = await import('@arkade-os/swap')
      const result = await client.pay(destination, {
        maxFee: { amount: 500n, asset: swap.btcOn('arkade', input.network) },
      })
      return {
        txid: result.txid ?? result.swap?.id ?? 'swap-submitted',
        mode: 'live',
      }
    },
    async dispose() {
      await client.stop()
    },
  }
}

export async function createSwapAdapter(input: {
  wallet?: IWallet
  network?: ArkadeNetworkName
  mode?: ArkadeRuntimeMode | SwapAdapterMode
} = {}): Promise<SwapAdapter> {
  const config = arkadeRuntimeConfig({
    network: input.network ?? ARKADE_NETWORK,
    mode: input.mode === 'mock' ? 'demo' : input.mode,
  })
  if (config.mode === 'demo' || input.mode === 'mock') {
    return mockAdapter(config.network)
  }
  if (!input.wallet) {
    throw new Error('Live Lightning swaps need an Arkade wallet on Bitcoin mainnet or Mutinynet')
  }
  return liveAdapter({ wallet: input.wallet, network: config.network })
}
