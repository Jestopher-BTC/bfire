import { describe, expect, it } from 'vitest'
import { encrypt, getConversationKey } from 'nostr-tools/nip44'
import { finalizeEvent, generateSecretKey, getEventHash, getPublicKey } from 'nostr-tools/pure'
import { joinCopyFragments, MAX_WRAP_BYTES, openCopyWrap, wrapCopy } from '../../src/state/v03/copies'

const wrapBytes = (wrap: unknown) => new TextEncoder().encode(JSON.stringify(wrap)).length

const NOW = 1_700_000_000

function wrapsOf(payload: Parameters<typeof wrapCopy>[0]['payload'], secret: Uint8Array, self: string) {
  return wrapCopy({ payload, secret, self, keepUntil: NOW + 86_400, now: NOW })
}

describe('copy wrap size', () => {
  it('keeps every published wrap under 32,768 bytes and still joins a split copy', () => {
    const secret = generateSecretKey()
    const self = getPublicKey(secret)
    const rumor = {
      id: '',
      pubkey: self,
      created_at: NOW,
      kind: 3402,
      tags: [['p', self]],
      content: 'p'.repeat(24_000),
    }
    rumor.id = getEventHash(rumor as never)
    const payload = { v: 1 as const, trade: 'bb'.repeat(32), rumor: rumor as never }
    const wraps = wrapsOf(payload, secret, self)
    expect(wraps.length).toBeGreaterThan(1)
    for (const wrap of wraps) {
      expect(wrapBytes(wrap)).toBeLessThan(MAX_WRAP_BYTES)
    }
    const fragments = wraps.map((wrap) => openCopyWrap(wrap, secret, self)!.fragment!)
    expect(joinCopyFragments(fragments)?.rumor?.content).toHaveLength(24_000)
  })

  it('still opens an older unsplit copy whose wrap is larger than the new relay limit', () => {
    const secret = generateSecretKey()
    const self = getPublicKey(secret)
    const rumor = {
      pubkey: self,
      created_at: NOW,
      kind: 3402,
      tags: [['p', self]],
      content: 'q'.repeat(18_000),
    }
    const full = { ...rumor, id: getEventHash(rumor as never) }
    const payload = JSON.stringify({ v: 1, trade: 'cc'.repeat(32), rumor: full })
    const seal = finalizeEvent(
      { kind: 13, created_at: NOW, tags: [], content: encrypt(JSON.stringify({ bf: 'bfire-v03-copy/1', body: payload }), getConversationKey(secret, self)) },
      secret,
    )
    const wrapKey = generateSecretKey()
    const wrap = finalizeEvent(
      {
        kind: 1059,
        created_at: NOW,
        tags: [['p', self], ['expiration', String(NOW + 86_400)]],
        content: encrypt(JSON.stringify(seal), getConversationKey(wrapKey, self)),
      },
      wrapKey,
    )
    expect(wrapBytes(wrap)).toBeGreaterThan(MAX_WRAP_BYTES)
    expect(openCopyWrap(wrap, secret, self)?.payload?.rumor?.content).toHaveLength(18_000)
  })
})
