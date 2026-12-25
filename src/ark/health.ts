import { RestOperatorProvider } from '@arkade-os/sdk'
import { operatorUrlFor, type ArkadeNetworkName } from '../protocol/constants'
import { arkadeRuntimeConfig, type ArkadeRuntimeMode } from './config'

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
  checkedAt: number
  error?: string
}

async function probeSwapRegistry(network: ArkadeNetworkName): Promise<{ reachable: boolean; detail: string }> {
  try {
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
  } catch (error) {
    return {
      reachable: false,
      detail: error instanceof Error ? error.message : 'Swap registry unreachable',
    }
  }
}

export async function checkArkadeHealth(input: {
  network?: ArkadeNetworkName
  operatorUrl?: string
  mode?: ArkadeRuntimeMode
} = {}): Promise<ArkadeHealthReport> {
  const config = arkadeRuntimeConfig({
    network: input.network,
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
    const swapper = await probeSwapRegistry(config.network)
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
