/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { SellPage } from '../src/pages/Sell'
import { SNAP_DEFAULT_L402_ENDPOINT, saveSnapEndpointUrl, saveSnapToListEnabled } from '../src/lib/snapToList'

const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='
const CROPPED_JPEG = 'data:image/jpeg;base64,/9j/cropped=='

const fetchListings = vi.fn(async () => [] as NostrEvent[])

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: async (event: NostrEvent) => ({ ok: ['wss://relay.example'], failed: [], reasons: {}, event }),
    fetchListingByShareId: async () => null,
    queryEvents: async () => [],
    onRelayReconnect: () => () => {},
  }
})

vi.mock('../src/lib/snapImage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/snapImage')>()
  return {
    ...actual,
    prepareSnapPhoto: async () => ({
      mime: 'image/jpeg' as const,
      dataBase64: 'abc',
      dataUrl: TINY_JPEG,
      width: 1280,
      height: 960,
    }),
    prepareSnapImages: async () => [
      {
        mime: 'image/jpeg' as const,
        dataBase64: 'abc',
        dataUrl: TINY_JPEG,
        width: 1280,
        height: 960,
      },
    ],
    cropSnapPhoto: async () => CROPPED_JPEG,
  }
})

function renderSell() {
  return render(
    <AppStateProvider>
      <MemoryRouter>
        <SellPage />
      </MemoryRouter>
    </AppStateProvider>,
  )
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  saveSnapToListEnabled(true)
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Snap to List live L402 flow', () => {
  it('keeps demo scenarios in preview even when the default live endpoint is set', async () => {
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    await user.click(screen.getByRole('button', { name: /One camera, several angles/ }))
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(screen.getByRole('button', { name: 'Simulate L402 Payment (Preview)' })).toBeTruthy()
  })

  it('keeps uploaded photos in preview after the endpoint is explicitly cleared', async () => {
    saveSnapEndpointUrl('')
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', { type: 'image/jpeg' })
    const library = document.querySelector('input[aria-label="Choose Snap to List photos"]') as HTMLInputElement
    await user.upload(library, file)
    expect(await screen.findByAltText('Snap photo 1')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(screen.getByRole('button', { name: 'Simulate L402 Payment (Preview)' })).toBeTruthy()
  })

  it('posts uploaded photos to the default live endpoint when the user has not customized it', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe(SNAP_DEFAULT_L402_ENDPOINT)
      return new Response(
        JSON.stringify({
          invoice: 'lnbc2000n1pliveinvoice',
          paymentHash: 'aa'.repeat(32),
          amountSats: 200,
          macaroon: 'bWFjYXJvb24=',
          checkoutUrl: 'https://ambosspay.com/checkout/default-endpoint',
          transactionId: 'tx-default',
        }),
        { status: 402 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', { type: 'image/jpeg' })
    const library = document.querySelector('input[aria-label="Choose Snap to List photos"]') as HTMLInputElement
    await user.upload(library, file)
    expect(await screen.findByAltText('Snap photo 1')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    expect(fetchMock).toHaveBeenCalled()
  })

  it('opens Amboss checkout after a 402, then replays the paid request and crops the draft photo', async () => {
    saveSnapEndpointUrl('https://snap.example/l402')
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      if (!headers.get('Authorization')) {
        return new Response(
          JSON.stringify({
            invoice: 'lnbc2000n1pliveinvoice',
            paymentHash: 'aa'.repeat(32),
            amountSats: 200,
            expiresAt: '2026-12-27T23:00:00Z',
            macaroon: 'bWFjYXJvb24=',
            checkoutUrl: 'https://ambosspay.com/checkout/7d9f1b3c-5e7a-4c2e-8f0a-2b4d6f8a0c1e',
            transactionId: 'tx-1',
          }),
          { status: 402, headers: { 'WWW-Authenticate': 'L402 macaroon="bWFjYXJvb24=", invoice="lnbc2000n1pliveinvoice"' } },
        )
      }
      expect(headers.get('Authorization')).toBe('L402 bWFjYXJvb24=')
      expect(JSON.parse(String(init?.body))).toEqual({
        mode: 'single',
        pricing: 'market',
        zipPrefix: '',
        images: [{ mime: 'image/jpeg', dataBase64: 'abc' }],
      })
      return new Response(
        JSON.stringify({
          mode: 'single',
          pricing: 'market',
          btcUsdRate: 100000,
          drafts: [
            {
              id: 'live-camera',
              title: 'Live Canon AE-1',
              condition: 'Good',
              description: 'Shutter works',
              tags: ['camera'],
              priceSats: 240000,
              cropBox: [0.1, 0.1, 0.5, 0.5],
              comps: [
                {
                  title: 'Sold AE-1',
                  soldSats: 230000,
                  condition: 'Good',
                  preview: false,
                  url: 'https://example.com/sold/ae-1',
                },
              ],
            },
          ],
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', { type: 'image/jpeg' })
    const library = document.querySelector('input[aria-label="Choose Snap to List photos"]') as HTMLInputElement
    await user.upload(library, file)
    expect(await screen.findByAltText('Snap photo 1')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))

    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    const frame = screen.getByTitle('Amboss checkout') as HTMLIFrameElement
    expect(frame.hasAttribute('sandbox')).toBe(false)
    expect(screen.getByRole('button', { name: 'Copy invoice' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open in Lightning wallet' })).toBeTruthy()

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    )
    expect(screen.queryByRole('heading', { name: 'Draft deck' })).toBeNull()

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    )

    expect(await screen.findByRole('heading', { name: 'Draft deck' })).toBeTruthy()
    expect(screen.getByDisplayValue('Live Canon AE-1')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sold AE-1' }).getAttribute('href')).toBe('https://example.com/sold/ae-1')
    expect(screen.queryByText(/preview \/ example data/)).toBeNull()
    const thumb = document.querySelector('.snap-draft-thumb') as HTMLImageElement
    expect(thumb.src).toBe(CROPPED_JPEG)

    await user.click(screen.getByRole('button', { name: 'Load into Sell Form' }))
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect((screen.getByPlaceholderText('Floor lamp') as HTMLInputElement).value).toBe('Live Canon AE-1')
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('shows a retry path when Amboss reports an expired checkout', async () => {
    saveSnapEndpointUrl('https://snap.example/l402')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            invoice: 'lnbc2000n1pliveinvoice',
            paymentHash: 'aa'.repeat(32),
            amountSats: 200,
            macaroon: 'bWFjYXJvb24=',
            checkoutUrl: 'https://ambosspay.com/checkout/expired',
            transactionId: 'tx-2',
          }),
          { status: 402 },
        )
      }),
    )
    const user = userEvent.setup()
    renderSell()
    await user.click(screen.getByRole('button', { name: 'Start Snap to List' }))
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', { type: 'image/jpeg' })
    const library = document.querySelector('input[aria-label="Choose Snap to List photos"]') as HTMLInputElement
    await user.upload(library, file)
    await user.click(screen.getByRole('button', { name: 'Continue to L402 invoice' }))
    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:status', status: 'expired' },
      }),
    )
    expect(await screen.findByText(/This checkout expired/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Request a fresh invoice' })).toBeTruthy()
  })
})
