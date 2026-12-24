import { describe, expect, it } from 'vitest'
import { buildMadEscrowScript, deriveMadEscrow } from '../src/protocol/madEscrow'

const buyer = '11'.repeat(32)
const seller = '22'.repeat(32)
const server = '33'.repeat(32)
const timeoutAt = 1_800_000_000
const exitDelay = { type: 'blocks' as const, value: 2048n }

describe('shared MAD escrow builder', () => {
  it('produces the same address as deriveMadEscrow for the configured network', async () => {
    const built = buildMadEscrowScript({
      buyerPubkey: buyer,
      sellerPubkey: seller,
      serverPubkey: server,
      timeoutAt,
      exitDelay,
    })
    const derived = await deriveMadEscrow({
      buyerPubkey: buyer,
      sellerPubkey: seller,
      serverPubkey: server,
      timeoutAt,
      exitDelay,
    })
    expect(derived.source).toBe('arkade-sdk')
    expect(derived.address).toBe(built.address)
    expect(derived.pkScript).toBe(built.pkScript)
    expect(built.address.startsWith('tark1') || built.address.startsWith('ark1')).toBe(true)
  })

  it('encodes a different address prefix on bitcoin than on mutinynet', () => {
    const mutinynet = buildMadEscrowScript({
      buyerPubkey: buyer,
      sellerPubkey: seller,
      serverPubkey: server,
      timeoutAt,
      exitDelay,
      network: 'mutinynet',
    })
    const bitcoin = buildMadEscrowScript({
      buyerPubkey: buyer,
      sellerPubkey: seller,
      serverPubkey: server,
      timeoutAt,
      exitDelay,
      network: 'bitcoin',
    })
    expect(mutinynet.address.startsWith('tark1')).toBe(true)
    expect(bitcoin.address.startsWith('ark1')).toBe(true)
    expect(mutinynet.pkScript).toBe(bitcoin.pkScript)
  })
})
