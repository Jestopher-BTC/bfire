import { homedir } from 'node:os'
import { join } from 'node:path'

export const DEFAULT_STATE_DIR_NAME = '.bfire-mcp'

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.BFIRE_MCP_STATE_DIR?.trim()
  return configured || join(homedir(), DEFAULT_STATE_DIR_NAME)
}

export function stateFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), 'state.json')
}

export function policyFilePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(stateDir(env), 'policy.json')
}

export function envFlag(name: string, env: NodeJS.ProcessEnv = process.env): string {
  return env[name]?.trim() ?? ''
}

export const DEFAULT_SNAP_TO_LIST_URL = 'https://snap.boltda.sh/v1/snap-to-list'

export function snapToListUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return envFlag('BFIRE_SNAP_TO_LIST_URL', env) || DEFAULT_SNAP_TO_LIST_URL
}
