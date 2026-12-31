import type { LiveOperator } from '../../../src/ark/bondEscrow1/terms'
import type { RelayClient } from './relays'
import { createRelayClient } from './relays'
import { loadOrCreateIdentity, type AgentIdentity } from './identity'
import { loadPolicy, type OwnerPolicy } from './policy'

export interface Runtime {
  env: NodeJS.ProcessEnv
  identity: AgentIdentity
  policy: OwnerPolicy
  relays: RelayClient
  /** Tests inject a clock. Production uses Unix seconds. */
  clock?: () => number
  /** Tests inject operator facts. Production reads the pinned operator with BondService. */
  readOperator?: (operatorUrl: string) => Promise<LiveOperator>
}

export function createRuntime(options?: {
  env?: NodeJS.ProcessEnv
  relays?: RelayClient
  identity?: AgentIdentity
  policy?: OwnerPolicy
  clock?: () => number
  readOperator?: (operatorUrl: string) => Promise<LiveOperator>
}): Runtime {
  const env = options?.env ?? process.env
  return {
    env,
    identity: options?.identity ?? loadOrCreateIdentity(env),
    policy: options?.policy ?? loadPolicy(env),
    relays: options?.relays ?? createRelayClient(),
    clock: options?.clock,
    readOperator: options?.readOperator,
  }
}
