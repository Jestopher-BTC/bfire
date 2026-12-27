import { describe, expect, it } from 'vitest'
import { highlightSnippet, searchDocs } from '../src/docs/search'

function topHref(query: string): string {
  const hits = searchDocs(query)
  expect(hits.length).toBeGreaterThan(0)
  return hits[0]!.record.href
}

describe('docs full-text search', () => {
  it('ranks Cash App cashtag results onto the Lightning Address section', () => {
    const hits = searchDocs('cashtag')
    expect(hits.some((hit) => hit.record.href === '/docs/lightning#get-lightning-address')).toBe(true)
    expect(hits[0]?.snippet.toLowerCase()).toMatch(/cashtag|cash\.app/)
  })

  it('finds what3words, Blossom, OpenSats, partial refund, and MCP sections', () => {
    expect(searchDocs('what3words').some((hit) => hit.record.href === '/docs/listings#meetup-what3words')).toBe(true)
    expect(searchDocs('Blossom').some((hit) => hit.record.href === '/docs/listings#blossom')).toBe(true)
    expect(searchDocs('OpenSats').some((hit) => hit.record.href.includes('forfeit') || hit.record.href.includes('trail-fund'))).toBe(
      true,
    )
    expect(searchDocs('partial refund').some((hit) => hit.record.href === '/docs/trading#discount')).toBe(true)
    expect(searchDocs('MCP').some((hit) => hit.record.path === '/docs/mcp')).toBe(true)
  })

  it('finds Phase 2 Arkade, payout, and MCP terms', () => {
    expect(searchDocs('VTXO').some((hit) => hit.record.path === '/docs/arkade' || hit.record.href.includes('vtxo'))).toBe(true)
    expect(searchDocs('solverLimits').some((hit) => hit.record.path === '/docs/arkade' || hit.record.path === '/docs/live')).toBe(true)
    expect(searchDocs('payoutSweep').some((hit) => hit.record.path === '/docs/arkade' || hit.record.path === '/docs/lightning')).toBe(true)
    expect(searchDocs('recoveryStore').some((hit) => hit.record.path === '/docs/arkade')).toBe(true)
    expect(searchDocs('trade.fund_psbt').some((hit) => hit.record.path === '/docs/mcp' || hit.record.path === '/docs/arkade')).toBe(true)
    expect(searchDocs('verifyLive').some((hit) => hit.record.path === '/docs/proofs' || hit.record.path === '/docs/arkade')).toBe(true)
    expect(searchDocs('cashtag').some((hit) => hit.record.href === '/docs/lightning#get-lightning-address')).toBe(true)
    expect(searchDocs('bfire@ambosspay.com').some((hit) => hit.record.href.includes('forfeit') || hit.record.href.includes('trail-fund'))).toBe(
      true,
    )
    expect(searchDocs('Open in Maps').some((hit) => hit.record.path === '/docs/proofs' || hit.record.path === '/docs/listings')).toBe(true)
  })

  it('indexes NIP numbers and FAQ questions', () => {
    expect(topHref('NIP-99')).toContain('/docs/nostr')
    expect(searchDocs('NIP-99').some((hit) => hit.record.href === '/docs/nostr#nips')).toBe(true)
    expect(searchDocs('Why lock double').some((hit) => hit.record.href === '/docs/faq#why-lock-double')).toBe(true)
    expect(searchDocs('withdraw immediately').some((hit) => hit.record.href === '/docs/live#withdraw-now')).toBe(true)
    expect(searchDocs('beta-solver').some((hit) => hit.record.path === '/docs/live' || hit.record.path === '/docs/lightning')).toBe(
      true,
    )
    expect(searchDocs('trail fund').some((hit) => hit.record.href === '/docs/faq#trail-fund')).toBe(true)
    expect(searchDocs('bfire@ambosspay.com').some((hit) => hit.record.href.includes('forfeit') || hit.record.href.includes('trail-fund'))).toBe(
      true,
    )
  })

  it('highlights the matched query inside a snippet', () => {
    const parts = highlightSnippet('Cash App uses cashtag@cash.app for payouts.', 'cashtag')
    expect(parts.some((part) => part.match && /cashtag/i.test(part.text))).toBe(true)
  })
})
