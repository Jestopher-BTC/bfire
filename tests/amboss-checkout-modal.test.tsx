/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { AmbossCheckoutModal } from '../src/components/AmbossCheckoutModal'

afterEach(() => {
  cleanup()
})

describe('Amboss checkout modal', () => {
  it('hosts the checkout iframe without a sandbox attribute and resizes from Amboss messages', async () => {
    const onStatus = vi.fn()
    render(
      <AmbossCheckoutModal
        checkoutUrl="https://ambosspay.com/checkout/7d9f1b3c-5e7a-4c2e-8f0a-2b4d6f8a0c1e"
        onClose={() => {}}
        onStatus={onStatus}
      />,
    )
    const frame = screen.getByTitle('Amboss checkout') as HTMLIFrameElement
    expect(frame.getAttribute('src')).toBe('https://ambosspay.com/checkout/7d9f1b3c-5e7a-4c2e-8f0a-2b4d6f8a0c1e')
    expect(frame.getAttribute('allow')).toBe('clipboard-write')
    expect(frame.hasAttribute('sandbox')).toBe(false)

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        data: { type: 'amboss:checkout:height', height: 420 },
      }),
    )
    expect(frame.style.height).not.toBe('420px')

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:height', height: 420 },
      }),
    )
    await waitFor(() => {
      expect(frame.style.height).toBe('420px')
    })

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    )
    expect(onStatus).toHaveBeenCalledWith('paid')
  })
})
