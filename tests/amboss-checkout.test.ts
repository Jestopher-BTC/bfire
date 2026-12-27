/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest'
import {
  AMBOSS_CHECKOUT_ORIGIN,
  clampAmbossIframeHeight,
  isAmbossCheckoutUrl,
  parseAmbossCheckoutMessage,
} from '../src/lib/ambossCheckout'

describe('Amboss checkout helpers', () => {
  it('accepts only https checkout URLs on ambosspay.com', () => {
    expect(isAmbossCheckoutUrl('https://ambosspay.com/checkout/abc')).toBe(true)
    expect(isAmbossCheckoutUrl('https://evil.example/checkout/abc')).toBe(false)
    expect(isAmbossCheckoutUrl('http://ambosspay.com/checkout/abc')).toBe(false)
  })

  it('ignores postMessage events from other origins and unknown payloads', () => {
    expect(
      parseAmbossCheckoutMessage({
        origin: 'https://evil.example',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    ).toBeNull()
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:status', status: 'pending' },
      }),
    ).toBeNull()
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:height', height: 0 },
      }),
    ).toBeNull()
  })

  it('reads height and paid/expired/failed status from the Amboss origin', () => {
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:height', checkoutId: 'abc', height: 640 },
      }),
    ).toEqual({ type: 'amboss:checkout:height', checkoutId: 'abc', height: 640 })
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    ).toMatchObject({ type: 'amboss:checkout:status', status: 'paid' })
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:status', status: 'expired' },
      }),
    ).toMatchObject({ status: 'expired' })
    expect(
      parseAmbossCheckoutMessage({
        origin: AMBOSS_CHECKOUT_ORIGIN,
        data: { type: 'amboss:checkout:status', status: 'failed' },
      }),
    ).toMatchObject({ status: 'failed' })
  })

  it('clamps iframe height to the viewport', () => {
    expect(clampAmbossIframeHeight(1200, 800, 56)).toBe(744)
    expect(clampAmbossIframeHeight(120, 800, 56)).toBe(280)
    expect(clampAmbossIframeHeight(500, 800, 56)).toBe(500)
  })
})
