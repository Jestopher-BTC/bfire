import type { RelayClient } from './relays'
import { createRelayClient } from './relays'
import { loadOrCreateIdentity, type AgentIdentity } from './identity'
import { loadPolicy, type OwnerPolicy } from './policy'

export interface Runtime {
  env: NodeJS.ProcessEnv
  identity: AgentIdentity
  policy: OwnerPolicy
  relays: RelayClient
}

export function createRuntime(options?: {
  env?: NodeJS.ProcessEnv
  relays?: RelayClient
  identity?: AgentIdentity
  policy?: OwnerPolicy
}): Runtime {
  const env = options?.env ?? process.env
  return {
    env,
    identity: options?.identity ?? loadOrCreateIdentity(env),
    policy: options?.policy ?? loadPolicy(env),
    relays: options?.relays ?? createRelayClient(),
  }
}
