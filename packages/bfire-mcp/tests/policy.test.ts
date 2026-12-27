import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_POLICY, evaluateSpendPolicy, loadPolicy, mergePolicy } from '../src/policy'
import { tempEnv } from './helpers'

describe('owner policy', () => {
  it('loads defaults and overlays policy.json plus env', () => {
    const env = tempEnv()
    delete env.BFIRE_MCP_PAYOUT_LUD16
    writeFileSync(
      join(env.BFIRE_MCP_STATE_DIR!, 'policy.json'),
      JSON.stringify({ max_trade_sats: 50_000, payout_lightning_address: 'owner@example.com' }),
    )
    env.BFIRE_MCP_MAX_AUTO_DISCOUNT_PCT = '5'
    const policy = loadPolicy(env)
    expect(policy.max_trade_sats).toBe(50_000)
    expect(policy.max_auto_discount_pct).toBe(5)
    expect(policy.require_human_approval_above_sats).toBe(DEFAULT_POLICY.require_human_approval_above_sats)
    expect(policy.allowed_forfeit_addresses).toContain('bfire@ambosspay.com')
    expect(policy.allowed_forfeit_addresses).toContain('opensats@npub.cash')
    expect(policy.payout_lightning_address).toBe('owner@example.com')
  })

  it('uses defaults when policy.json does not exist yet', () => {
    const env = tempEnv()
    delete env.BFIRE_MCP_PAYOUT_LUD16
    const policy = loadPolicy(env)
    expect(policy.max_trade_sats).toBe(DEFAULT_POLICY.max_trade_sats)
  })

  it('fails closed on malformed policy.json instead of restoring the default cap', () => {
    const env = tempEnv()
    writeFileSync(join(env.BFIRE_MCP_STATE_DIR!, 'policy.json'), '{ "max_trade_sats": 5000, }\n')
    expect(() => loadPolicy(env)).toThrow(/Malformed JSON/)
  })

  it('fails closed when policy.json fails schema validation', () => {
    const env = tempEnv()
    writeFileSync(join(env.BFIRE_MCP_STATE_DIR!, 'policy.json'), JSON.stringify({ max_trade_sats: -5 }))
    expect(() => loadPolicy(env)).toThrow(/max_trade_sats/)
  })

  it('rejects trades over the cap, unknown forfeit addresses, and large live locks', () => {
    const policy = mergePolicy(DEFAULT_POLICY, { payout_lightning_address: 'agent@example.com' })
    expect(
      evaluateSpendPolicy({
        policy,
        itemSats: 200_000,
        lockSats: 400_000,
        forfeit: 'bfire@ambosspay.com',
        live: false,
      }).ok,
    ).toBe(false)
    expect(
      evaluateSpendPolicy({
        policy,
        itemSats: 10_000,
        lockSats: 20_000,
        forfeit: 'stranger@example.com',
        live: false,
      }).reasons[0],
    ).toMatch(/allowed_forfeit_addresses/)
    const live = evaluateSpendPolicy({
      policy,
      itemSats: 20_000,
      lockSats: 40_000,
      forfeit: 'bfire@ambosspay.com',
      live: true,
    })
    expect(live.requiresHumanApproval).toBe(true)
    expect(live.ok).toBe(false)
    expect(live.reasons.join(' ')).toMatch(/Out-of-band owner approval/)
    expect(live.reasons.join(' ')).not.toMatch(/human_approved/)
  })
})
