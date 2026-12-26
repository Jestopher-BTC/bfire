import { describe, expect, it } from 'vitest'
import { bolt11AmountSats, swapInQuote } from '../src/lib/bolt11'

describe('BOLT11 invoice amounts', () => {
  it('reads a nano-denominated Mutinynet invoice amount', () => {
    expect(bolt11AmountSats('lntb10530n1bfireswapinvoice')).toBe(1053)
    expect(bolt11AmountSats('lntbs10530n1bfireswapinvoice')).toBe(1053)
  })

  it('reports net receive, invoice total, and solver fee for a 1000-sat swap-in', () => {
    const quote = swapInQuote(1000, 'lntb10530n1bfireswapinvoice')
    expect(quote.netSats).toBe(1000)
    expect(quote.invoiceSats).toBe(1053)
    expect(quote.feeSats).toBe(53)
  })

  it('encodes a mock 1000-sat invoice as 1000 sats', () => {
    expect(bolt11AmountSats('lnbcrt10000n1bfiredemomockinvoice')).toBe(1000)
  })
})
