import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  BFIRE_MAINTAINERS_FORFEIT,
  MAINNET_FORFEIT,
} from '../../../src/protocol/constants'
import { isLightningAddress, normalizeLightningAddress } from '../../../src/lib/lightning'
import { policyFilePath, stateDir } from './config'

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
  let filePolicy: Record<string, unknown> = {}
  if (existsSync(path)) {
    try {
      filePolicy = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    } catch {
      filePolicy = {}
    }
  }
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
  humanApproved?: boolean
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
  if (input.live && requiresHumanApproval && !input.humanApproved) {
    reasons.push(
      `Live action locks ${input.lockSats} sats, above require_human_approval_above_sats ${input.policy.require_human_approval_above_sats}. Pass human_approved: true after the owner confirms.`,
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
    state_dir: stateDir(env),
  }
}
