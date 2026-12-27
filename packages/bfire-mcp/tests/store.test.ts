import { describe, expect, it } from 'vitest'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listingFromEvent } from '../../../src/protocol/listing'
import { loadOrCreateIdentity } from '../src/identity'
import { loadState, saveState, upsertTrade, type LocalTrade } from '../src/store'
import { sampleListingEvent, tempEnv } from './helpers'

describe('file-backed store', () => {
  it('persists identity and trades under BFIRE_MCP_STATE_DIR', () => {
    const env = tempEnv()
    const identity = loadOrCreateIdentity(env)
    const again = loadOrCreateIdentity(env)
    expect(again.pubkey).toBe(identity.pubkey)
    expect(again.tradePubkey).toBe(identity.tradePubkey)
    expect(identity.tradePubkey).toMatch(/^[0-9a-f]{64}$/)
    const listing = listingFromEvent(sampleListingEvent())!
    const trade: LocalTrade = {
      tradeId: 'trade_test',
      listing,
      role: 'buyer',
      stage: 'offered',
      buyerTradePubkey: '11'.repeat(32),
      sellerTradePubkey: listing.pubkey,
      buyerArkPk: '22'.repeat(32),
      sellerArkPk: '',
      buyerLud16: 'agent@example.com',
      sellerLud16: '',
      timeoutAt: null,
      offerExpiresAt: 1,
      lockDeadline: null,
      acceptedAt: null,
      partialDelta: 0,
      messages: [],
      lastEnvelopeSeq: 1,
      lastLamport: 1,
      termsHash: 'aa'.repeat(32),
      createdAt: 1,
      updatedAt: 1,
    }
    upsertTrade(trade, env)
    const loaded = loadState(env)
    expect(loaded.identity?.pubkey).toBe(identity.pubkey)
    expect(loaded.identity?.tradePubkey).toBe(identity.tradePubkey)
    expect(loaded.trades[0]?.tradeId).toBe('trade_test')
    const raw = JSON.parse(readFileSync(join(env.BFIRE_MCP_STATE_DIR!, 'state.json'), 'utf8')) as { version: number }
    expect(raw.version).toBe(1)
    saveState({ ...loaded, recovery: [{ tradeId: 'trade_test', kind: 'offer', createdAt: 2, payload: {} }] }, env)
    expect(loadState(env).recovery).toHaveLength(1)
  })

  it('fails closed on malformed state.json and does not overwrite the file', () => {
    const env = tempEnv()
    const identity = loadOrCreateIdentity(env)
    const path = join(env.BFIRE_MCP_STATE_DIR!, 'state.json')
    const corrupted = '{ "version": 1, "identity": '
    writeFileSync(path, corrupted)
    expect(() => loadState(env)).toThrow(/Malformed JSON/)
    expect(() => loadOrCreateIdentity(env)).toThrow(/Malformed JSON/)
    expect(readFileSync(path, 'utf8')).toBe(corrupted)
    expect(identity.pubkey).toMatch(/^[0-9a-f]{64}$/)
  })

  it('fails closed when state.json fails schema validation', () => {
    const env = tempEnv()
    loadOrCreateIdentity(env)
    const path = join(env.BFIRE_MCP_STATE_DIR!, 'state.json')
    const invalid = `${JSON.stringify({ version: 1, identity: { secretHex: 'nope', pubkey: '11'.repeat(32), createdAt: 1 }, trades: [], recovery: [] }, null, 2)}\n`
    writeFileSync(path, invalid)
    expect(() => loadState(env)).toThrow(/identity.secretHex/)
    expect(() => loadOrCreateIdentity(env)).toThrow(/identity.secretHex/)
    expect(readFileSync(path, 'utf8')).toBe(invalid)
  })
})
