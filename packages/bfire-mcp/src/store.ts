import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Listing, Role, TradeStage } from '../../../src/types'
import { stateDir, stateFilePath } from './config'

export interface StoredIdentity {
  secretHex: string
  pubkey: string
  createdAt: number
}

export interface TradeMessage {
  id: string
  kind: 'chat' | 'shipping' | 'meetup' | 'what3words' | 'proof' | 'delivery'
  text: string
  createdAt: number
  dryRun: boolean
}

export interface LocalTrade {
  tradeId: string
  listing: Listing
  role: Role
  stage: TradeStage
  buyerTradePubkey: string
  sellerTradePubkey: string
  buyerTradeSecretHex?: string
  sellerTradeSecretHex?: string
  buyerArkPk: string
  sellerArkPk: string
  buyerArkSecretHex?: string
  sellerArkSecretHex?: string
  buyerLud16: string
  sellerLud16: string
  timeoutAt: number | null
  offerExpiresAt: number | null
  lockDeadline: number | null
  acceptedAt: number | null
  partialDelta: number
  messages: TradeMessage[]
  lastEnvelopeSeq: number
  lastLamport: number
  termsHash: string
  createdAt: number
  updatedAt: number
}

export interface RecoveryCheckpoint {
  tradeId: string
  kind: 'offer' | 'escrow-plan' | 'settlement-plan' | 'message'
  createdAt: number
  payload: Record<string, unknown>
}

export interface McpState {
  version: 1
  identity: StoredIdentity | null
  trades: LocalTrade[]
  recovery: RecoveryCheckpoint[]
}

export function emptyState(): McpState {
  return { version: 1, identity: null, trades: [], recovery: [] }
}

function ensureDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  try {
    chmodSync(path, 0o700)
  } catch {
    // Directory mode is best-effort on filesystems that ignore chmod.
  }
}

export function loadState(env: NodeJS.ProcessEnv = process.env): McpState {
  const path = stateFilePath(env)
  if (!existsSync(path)) return emptyState()
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<McpState>
    return {
      version: 1,
      identity: parsed.identity ?? null,
      trades: Array.isArray(parsed.trades) ? parsed.trades : [],
      recovery: Array.isArray(parsed.recovery) ? parsed.recovery : [],
    }
  } catch {
    return emptyState()
  }
}

export function saveState(state: McpState, env: NodeJS.ProcessEnv = process.env): void {
  const dir = stateDir(env)
  const path = stateFilePath(env)
  ensureDir(dir)
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    // File mode is best-effort.
  }
}

export function updateState(mutator: (state: McpState) => McpState, env: NodeJS.ProcessEnv = process.env): McpState {
  const next = mutator(loadState(env))
  saveState(next, env)
  return next
}

export function upsertTrade(trade: LocalTrade, env: NodeJS.ProcessEnv = process.env): LocalTrade {
  updateState((state) => ({
    ...state,
    trades: [trade, ...state.trades.filter((item) => item.tradeId !== trade.tradeId)],
  }), env)
  return trade
}

export function findTrade(tradeId: string, env: NodeJS.ProcessEnv = process.env): LocalTrade | undefined {
  return loadState(env).trades.find((item) => item.tradeId === tradeId)
}

export function addRecovery(checkpoint: RecoveryCheckpoint, env: NodeJS.ProcessEnv = process.env): void {
  updateState((state) => ({
    ...state,
    recovery: [checkpoint, ...state.recovery].slice(0, 200),
  }), env)
}

export function persistIdentity(identity: StoredIdentity, env: NodeJS.ProcessEnv = process.env): StoredIdentity {
  updateState((state) => ({ ...state, identity }), env)
  return identity
}

export function stateDirectory(env: NodeJS.ProcessEnv = process.env): string {
  const dir = stateDir(env)
  ensureDir(dirname(stateFilePath(env)))
  return dir
}
