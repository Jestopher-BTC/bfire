import { OPERATOR_URL } from '@arkade-os/sdk'
import {
  ARKADE_NETWORK,
  BATCH_SAFETY_SEC,
  operatorUrlFor,
  parseArkadeNetwork,
  type ArkadeNetworkName,
} from '../protocol/constants'

export type ArkadeRuntimeMode = 'live' | 'demo'

export interface ArkadeRuntimeConfig {
  network: ArkadeNetworkName
  operatorUrl: string
  mode: ArkadeRuntimeMode
  batchSafetySec: number
}

function readEnv(name: 'VITE_ARKADE_NETWORK' | 'VITE_ARKADE_MODE' | 'VITE_ARKADE_DEMO'): string | undefined {
  try {
    const value = typeof import.meta !== 'undefined' ? import.meta.env?.[name] : undefined
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

export function parseArkadeRuntimeMode(value: string | undefined | null): ArkadeRuntimeMode {
  const normalized = (value ?? '').trim().toLowerCase()
  if (normalized === 'demo' || normalized === 'practice' || normalized === '1' || normalized === 'true') {
    return 'demo'
  }
  return 'live'
}

export function arkadeRuntimeMode(
  explicit?: ArkadeRuntimeMode | string | null,
): ArkadeRuntimeMode {
  if (explicit === 'live' || explicit === 'demo') return explicit
  if (explicit) return parseArkadeRuntimeMode(explicit)
  const fromMode = readEnv('VITE_ARKADE_MODE')
  if (fromMode) return parseArkadeRuntimeMode(fromMode)
  return parseArkadeRuntimeMode(readEnv('VITE_ARKADE_DEMO'))
}

export function arkadeNetwork(explicit?: string | null): ArkadeNetworkName {
  return parseArkadeNetwork(explicit ?? readEnv('VITE_ARKADE_NETWORK') ?? ARKADE_NETWORK)
}

export function arkadeRuntimeConfig(input: {
  network?: string | null
  mode?: ArkadeRuntimeMode | string | null
  operatorUrl?: string
} = {}): ArkadeRuntimeConfig {
  const network = arkadeNetwork(input.network)
  return {
    network,
    operatorUrl: input.operatorUrl ?? operatorUrlFor(network),
    mode: arkadeRuntimeMode(input.mode),
    batchSafetySec: BATCH_SAFETY_SEC,
  }
}

export function officialOperatorUrl(network: ArkadeNetworkName): string {
  return OPERATOR_URL[network]
}

export function isDemoMode(mode: ArkadeRuntimeMode = arkadeRuntimeMode()): boolean {
  return mode === 'demo'
}
