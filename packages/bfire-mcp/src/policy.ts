import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  BFIRE_MAINTAINERS_FORFEIT,
  MAINNET_FORFEIT,
} from '../../../src/protocol/constants'
import { isLightningAddress, normalizeLightningAddress } from '../../../src/lib/lightning'
import { policyFilePath, stateDir } from './config'
import { readJsonFile, requireJsonObject } from './jsonFile'

export interface OwnerPolicy {
  max_trade_sats: number
  max_auto_discount_pct: number
  require_human_approval_above_sats: number
  allowed_forfeit_addresses: string[]
  payout_lightning_address: string
}

export const DEFAULT_POLICY: OwnerPolicy = {
  max_trade_sats: 100_000,
  max_auto_discount_pct: 10,
  require_human_approval_above_sats: 25_000,
  allowed_forfeit_addresses: [BFIRE_MAINTAINERS_FORFEIT, MAINNET_FORFEIT],
  payout_lightning_address: '',
}

export interface PolicyDecision {
  ok: boolean
  reasons: string[]
  requiresHumanApproval: boolean
}

function asPositiveInt(value: unknown, fallback: number): number {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback
}

function asPercent(value: unknown, fallback: number): number {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) && parsed >= 0 && parsed <= 100 ? parsed : fallback
}

function normalizeForfeitList(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : DEFAULT_POLICY.allowed_forfeit_addresses
  const next = raw
    .filter((item): item is string => typeof item === 'string')
    .map((item) => normalizeLightningAddress(item))
    .filter((item) => isLightningAddress(item))
  return next.length ? [...new Set(next)] : [...DEFAULT_POLICY.allowed_forfeit_addresses]
}

function requirePositiveInt(value: unknown, field: string, path: string): number {
  const parsed = typeof value === 'string' ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${path} field ${field} must be a positive integer.`)
  }
  return parsed
}

function requirePercent(value: unknown, field: string, path: string): number {
  const parsed = typeof value === 'string' ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`${path} field ${field} must be a number from 0 to 100.`)
  }
  return parsed
}

function requireForfeitList(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${path} field allowed_forfeit_addresses must be a non-empty array of Lightning Addresses.`)
  }
  const next = value.map((item, index) => {
    if (typeof item !== 'string') {
      throw new Error(`${path} field allowed_forfeit_addresses[${index}] must be a Lightning Address.`)
    }
    const normalized = normalizeLightningAddress(item)
    if (!isLightningAddress(normalized)) {
      throw new Error(`${path} field allowed_forfeit_addresses[${index}] must be a Lightning Address.`)
    }
    return normalized
  })
  return [...new Set(next)]
}

function requirePayoutAddress(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${path} field payout_lightning_address must be a string.`)
  }
  const trimmed = value.trim()
  if (!trimmed) return ''
  const normalized = normalizeLightningAddress(trimmed)
  if (!isLightningAddress(normalized)) {
    throw new Error(`${path} field payout_lightning_address must be a Lightning Address.`)
  }
  return normalized
}

export function parsePolicyFile(value: unknown, path: string): Partial<OwnerPolicy> {
  const overlay = requireJsonObject(value, path)
  const parsed: Partial<OwnerPolicy> = {}
  if ('max_trade_sats' in overlay) parsed.max_trade_sats = requirePositiveInt(overlay.max_trade_sats, 'max_trade_sats', path)
  if ('max_auto_discount_pct' in overlay) {
    parsed.max_auto_discount_pct = requirePercent(overlay.max_auto_discount_pct, 'max_auto_discount_pct', path)
  }
  if ('require_human_approval_above_sats' in overlay) {
    parsed.require_human_approval_above_sats = requirePositiveInt(
      overlay.require_human_approval_above_sats,
      'require_human_approval_above_sats',
      path,
    )
  }
  if ('allowed_forfeit_addresses' in overlay) {
    parsed.allowed_forfeit_addresses = requireForfeitList(overlay.allowed_forfeit_addresses, path)
  }
  if ('payout_lightning_address' in overlay) {
    parsed.payout_lightning_address = requirePayoutAddress(overlay.payout_lightning_address, path)
  }
  return parsed
}

export function mergePolicy(base: OwnerPolicy, overlay: Partial<OwnerPolicy> | Record<string, unknown>): OwnerPolicy {
  const payout = typeof overlay.payout_lightning_address === 'string' ? overlay.payout_lightning_address : base.payout_lightning_address
  return {
    max_trade_sats: asPositiveInt(overlay.max_trade_sats, base.max_trade_sats),
    max_auto_discount_pct: asPercent(overlay.max_auto_discount_pct, base.max_auto_discount_pct),
    require_human_approval_above_sats: asPositiveInt(
      overlay.require_human_approval_above_sats,
      base.require_human_approval_above_sats,
    ),
    allowed_forfeit_addresses: overlay.allowed_forfeit_addresses
      ? normalizeForfeitList(overlay.allowed_forfeit_addresses)
      : [...base.allowed_forfeit_addresses],
    payout_lightning_address: payout && isLightningAddress(payout) ? normalizeLightningAddress(payout) : base.payout_lightning_address,
  }
}

export function policyFromEnv(env: NodeJS.ProcessEnv = process.env): Partial<OwnerPolicy> {
  const overlay: Partial<OwnerPolicy> = {}
  if (env.BFIRE_MCP_MAX_TRADE_SATS) overlay.max_trade_sats = Number(env.BFIRE_MCP_MAX_TRADE_SATS)
  if (env.BFIRE_MCP_MAX_AUTO_DISCOUNT_PCT) overlay.max_auto_discount_pct = Number(env.BFIRE_MCP_MAX_AUTO_DISCOUNT_PCT)
  if (env.BFIRE_MCP_REQUIRE_HUMAN_APPROVAL_ABOVE_SATS) {
    overlay.require_human_approval_above_sats = Number(env.BFIRE_MCP_REQUIRE_HUMAN_APPROVAL_ABOVE_SATS)
  }
  if (env.BFIRE_MCP_PAYOUT_LUD16) overlay.payout_lightning_address = env.BFIRE_MCP_PAYOUT_LUD16
  if (env.BFIRE_MCP_ALLOWED_FORFEIT_ADDRESSES) {
    overlay.allowed_forfeit_addresses = env.BFIRE_MCP_ALLOWED_FORFEIT_ADDRESSES.split(',').map((item) => item.trim())
  }
  return overlay
}

export function loadPolicy(env: NodeJS.ProcessEnv = process.env): OwnerPolicy {
  const path = policyFilePath(env)
  const file = readJsonFile(path)
  const filePolicy = file.missing ? {} : parsePolicyFile(file.value, path)
  return mergePolicy(mergePolicy(DEFAULT_POLICY, filePolicy), policyFromEnv(env))
}

export function writeDefaultPolicyFile(env: NodeJS.ProcessEnv = process.env): string {
  const path = policyFilePath(env)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  if (!existsSync(path)) {
    writeFileSync(path, `${JSON.stringify(DEFAULT_POLICY, null, 2)}\n`, { mode: 0o600 })
  }
  mkdirSync(stateDir(env), { recursive: true, mode: 0o700 })
  return path
}

export function evaluateSpendPolicy(input: {
  policy: OwnerPolicy
  itemSats: number
  lockSats: number
  forfeit?: string
  discountPct?: number
  live: boolean
}): PolicyDecision {
  const reasons: string[] = []
  if (input.itemSats > input.policy.max_trade_sats) {
    reasons.push(`Item price ${input.itemSats} sats exceeds max_trade_sats ${input.policy.max_trade_sats}.`)
  }
  if (input.lockSats > input.policy.max_trade_sats) {
    reasons.push(`Lock amount ${input.lockSats} sats exceeds max_trade_sats ${input.policy.max_trade_sats}.`)
  }
  if (input.forfeit) {
    const allowed = input.policy.allowed_forfeit_addresses.map((item) => item.toLowerCase())
    if (!allowed.includes(normalizeLightningAddress(input.forfeit))) {
      reasons.push(`Forfeit address ${input.forfeit} is not in allowed_forfeit_addresses.`)
    }
  }
  if (typeof input.discountPct === 'number' && input.discountPct > input.policy.max_auto_discount_pct) {
    reasons.push(
      `Discount ${input.discountPct}% exceeds max_auto_discount_pct ${input.policy.max_auto_discount_pct}.`,
    )
  }
  const requiresHumanApproval = input.lockSats > input.policy.require_human_approval_above_sats
  if (input.live && requiresHumanApproval) {
    reasons.push(
      `Live action locks ${input.lockSats} sats, above require_human_approval_above_sats ${input.policy.require_human_approval_above_sats}. Out-of-band owner approval is not implemented in bfire-mcp v1.`,
    )
  }
  return { ok: reasons.length === 0, reasons, requiresHumanApproval }
}

export function publicPolicyView(policy: OwnerPolicy, env: NodeJS.ProcessEnv = process.env) {
  return {
    ...policy,
    default_forfeit_address: BFIRE_MAINTAINERS_FORFEIT,
    opensats_forfeit_address: MAINNET_FORFEIT,
    nwc_configured: Boolean(env.BFIRE_MCP_NWC_URL?.trim()),
    live_trading_enabled: false,
    state_dir: stateDir(env),
  }
}
