import { RestOperatorProvider } from '@arkade-os/sdk'
import { ARKADE_NETWORK, operatorUrlFor, type ArkadeNetworkName } from '../protocol/constants'
import { arkadeRuntimeConfig, type ArkadeRuntimeMode } from './config'
import { MAINNET_LIGHTNING_CARD } from './swap'

export interface ArkadeHealthReport {
  mode: ArkadeRuntimeMode
  network: ArkadeNetworkName
  operatorUrl: string
  operatorReachable: boolean
  operatorNetwork?: string
  signerPubkey?: string
  unilateralExitDelay?: string
  vtxoMinAmount?: string
  swapperReachable: boolean
  swapperDetail: string
  swapPair?: string
  checkedAt: number
  error?: string
}

async function probeSwapRegistry(network: ArkadeNetworkName): Promise<{ reachable: boolean; detail: string }> {
  const swap = await import('@arkade-os/swap')
  const registry = swap.REGISTRY_URL[network]
  if (!registry) {
    return { reachable: false, detail: `No solver registry is configured for ${network}` }
  }
  const response = await fetch(registry, { method: 'GET' })
  if (!response.ok) {
    return { reachable: false, detail: `Solver registry returned HTTP ${response.status}` }
  }
  return { reachable: true, detail: `Solver registry reachable at ${registry}` }
}

async function probeNostrRelay(url: string): Promise<boolean> {
  if (typeof WebSocket === 'undefined') return false
  return await new Promise((resolve) => {
    const socket = new WebSocket(url)
    const timer = setTimeout(() => {
      socket.close()
      resolve(false)
    }, 8_000)
    socket.addEventListener('open', () => {
      clearTimeout(timer)
      socket.close()
      resolve(true)
    })
    socket.addEventListener('error', () => {
      clearTimeout(timer)
      resolve(false)
    })
  })
}

async function probeSwapper(network: ArkadeNetworkName): Promise<{
  reachable: boolean
  detail: string
  pair?: string
}> {
  try {
    const registry = await probeSwapRegistry(network)
    if (network === 'bitcoin') {
      const lightningMarket = MAINNET_LIGHTNING_CARD.markets.find(
        (market) => market.quote_asset.id.startsWith('bolt11:'),
      )
      const relay = MAINNET_LIGHTNING_CARD.transports.nostr.relays[0]
      const relayReachable = relay ? await probeNostrRelay(relay) : false
      const pair = lightningMarket ? 'BTC/lightning:BTC' : undefined
      if (!lightningMarket) {
        return { reachable: false, detail: 'Mainnet Lightning card has no bolt11 market' }
      }
      if (!relayReachable) {
        return {
          reachable: false,
          detail: `Mainnet Lightning solver card is pinned, but ${relay} did not accept a WebSocket connection. Registry: ${registry.detail}`,
          pair,
        }
      }
      return {
        reachable: true,
        detail: `Mainnet Lightning solver ${MAINNET_LIGHTNING_CARD.name} pinned; relay ${relay} reachable. ${registry.detail}`,
        pair,
      }
    }
    return { reachable: registry.reachable, detail: registry.detail, pair: 'BTC/BTC Lightning' }
  } catch (error) {
    return {
      reachable: false,
      detail: error instanceof Error ? error.message : 'Swapper unreachable',
    }
  }
}

export async function checkArkadeHealth(input: {
  network?: ArkadeNetworkName
  operatorUrl?: string
  mode?: ArkadeRuntimeMode
} = {}): Promise<ArkadeHealthReport> {
  const config = arkadeRuntimeConfig({
    network: input.network ?? ARKADE_NETWORK,
    mode: input.mode,
    operatorUrl: input.operatorUrl,
  })
  const checkedAt = Math.floor(Date.now() / 1000)
  if (config.mode === 'demo') {
    return {
      mode: 'demo',
      network: config.network,
      operatorUrl: config.operatorUrl,
      operatorReachable: false,
      swapperReachable: false,
      swapperDetail: 'Demo mode keeps Arkade operator and Lightning swaps offline.',
      checkedAt,
    }
  }

  try {
    const info = await new RestOperatorProvider(config.operatorUrl || operatorUrlFor(config.network)).getInfo()
    const swapper = await probeSwapper(config.network)
    return {
      mode: 'live',
      network: config.network,
      operatorUrl: config.operatorUrl,
      operatorReachable: true,
      operatorNetwork: info.network,
      signerPubkey: info.signerPubkey,
      unilateralExitDelay: String(info.unilateralExitDelay),
      vtxoMinAmount: String(info.vtxoMinAmount),
      swapperReachable: swapper.reachable,
      swapperDetail: swapper.detail,
      swapPair: swapper.pair,
      checkedAt,
    }
  } catch (error) {
    return {
      mode: 'live',
      network: config.network,
      operatorUrl: config.operatorUrl,
      operatorReachable: false,
      swapperReachable: false,
      swapperDetail: 'Skipped swapper probe because the operator was unreachable.',
      checkedAt,
      error: error instanceof Error ? error.message : 'Operator unreachable',
    }
  }
}
