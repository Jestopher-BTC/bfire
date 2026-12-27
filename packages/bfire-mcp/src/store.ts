import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Listing, Role, TradeStage } from '../../../src/types'
import { stateDir, stateFilePath } from './config'
import { readJsonFile, requireJsonObject } from './jsonFile'

const HEX_32 = /^[0-9a-f]{64}$/i

export interface StoredIdentity {
  secretHex: string
  pubkey: string
  createdAt: number
  tradeSecretHex?: string
  tradePubkey?: string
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

function requireHex32(value: unknown, field: string, path: string): string {
  if (typeof value !== 'string' || !HEX_32.test(value)) {
    throw new Error(`${path} field ${field} must be 32-byte hex.`)
  }
  return value.toLowerCase()
}

function parseIdentity(value: unknown, path: string): StoredIdentity | null {
  if (value == null) return null
  const identity = requireJsonObject(value, `${path} identity`)
  if (typeof identity.createdAt !== 'number' || !Number.isFinite(identity.createdAt)) {
    throw new Error(`${path} field identity.createdAt must be a finite number.`)
  }
  const parsed: StoredIdentity = {
    secretHex: requireHex32(identity.secretHex, 'identity.secretHex', path),
    pubkey: requireHex32(identity.pubkey, 'identity.pubkey', path),
    createdAt: identity.createdAt,
  }
  if ('tradeSecretHex' in identity || 'tradePubkey' in identity) {
    parsed.tradeSecretHex = requireHex32(identity.tradeSecretHex, 'identity.tradeSecretHex', path)
    parsed.tradePubkey = requireHex32(identity.tradePubkey, 'identity.tradePubkey', path)
  }
  return parsed
}

export function parseStateFile(value: unknown, path: string): McpState {
  const parsed = requireJsonObject(value, path)
  if (parsed.version !== 1) {
    throw new Error(`${path} field version must be 1.`)
  }
  if (!Array.isArray(parsed.trades)) {
    throw new Error(`${path} field trades must be an array.`)
  }
  if (!Array.isArray(parsed.recovery)) {
    throw new Error(`${path} field recovery must be an array.`)
  }
  return {
    version: 1,
    identity: parseIdentity(parsed.identity, path),
    trades: parsed.trades as LocalTrade[],
    recovery: parsed.recovery as RecoveryCheckpoint[],
  }
}

export function loadState(env: NodeJS.ProcessEnv = process.env): McpState {
  const path = stateFilePath(env)
  const file = readJsonFile(path)
  if (file.missing) return emptyState()
  return parseStateFile(file.value, path)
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
