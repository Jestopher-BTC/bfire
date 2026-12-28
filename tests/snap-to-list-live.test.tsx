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
import { SNAP_DEFAULT_SERVICE_URL, saveSnapEndpointUrl } from '../src/lib/snapToList'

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

async function addPhoto(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Take or choose photos' }))
  const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'camera.jpg', { type: 'image/jpeg' })
  const library = document.querySelector('input[aria-label="Choose Snap to List photos"]') as HTMLInputElement
  await user.upload(library, file)
  expect(await screen.findByAltText('Snap photo 1')).toBeTruthy()
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('Snap to List live checkout flow', () => {
  it('posts uploaded photos to the default live service when the user has not customized it', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe(SNAP_DEFAULT_SERVICE_URL)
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
    await addPhoto(user)
    await user.click(screen.getByRole('button', { name: /Scan item · 200 sats/ }))
    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    expect(screen.queryByText(/L402/)).toBeNull()
    expect(screen.queryByRole('heading', { name: /invoice/i })).toBeNull()
    expect(fetchMock).toHaveBeenCalled()
  })

  it('opens Amboss checkout directly after scan, then lands on the editable listing', async () => {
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
    await addPhoto(user)
    await user.click(screen.getByRole('button', { name: /Scan item · 200 sats/ }))

    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    const frame = screen.getByTitle('Amboss checkout') as HTMLIFrameElement
    expect(frame.hasAttribute('sandbox')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Copy Lightning invoice' })).toBeNull()
    expect(screen.queryByText(/L402/)).toBeNull()

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://evil.example',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    )
    expect(screen.queryByRole('heading', { name: 'Review your listing' })).toBeNull()

    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:status', status: 'paid' },
      }),
    )

    expect(await screen.findByRole('heading', { name: 'Review your listing' })).toBeTruthy()
    expect(screen.getByDisplayValue('Live Canon AE-1')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sold AE-1' }).getAttribute('href')).toBe('https://example.com/sold/ae-1')
    expect(screen.queryByText(/preview \/ example data/)).toBeNull()
    const thumb = document.querySelector('.snap-draft-thumb') as HTMLImageElement
    expect(thumb.src).toBe(CROPPED_JPEG)

    await user.click(screen.getByRole('button', { name: 'Review & publish' }))
    expect(screen.getByRole('heading', { name: 'Sell something' })).toBeTruthy()
    expect((screen.getByPlaceholderText('Floor lamp') as HTMLInputElement).value).toBe('Live Canon AE-1')
    await waitFor(() => {
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('shows Copy Lightning invoice when checkout cannot open', async () => {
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
            transactionId: 'tx-fallback',
          }),
          { status: 402 },
        )
      }),
    )
    const user = userEvent.setup()
    renderSell()
    await addPhoto(user)
    await user.click(screen.getByRole('button', { name: /Scan item · 200 sats/ }))
    expect(await screen.findByRole('button', { name: 'Copy Lightning invoice' })).toBeTruthy()
    expect(screen.queryByTitle('Amboss checkout')).toBeNull()
    expect(screen.queryByText(/L402/)).toBeNull()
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
    await addPhoto(user)
    await user.click(screen.getByRole('button', { name: /Scan item · 200 sats/ }))
    expect(await screen.findByTitle('Amboss checkout')).toBeTruthy()
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: 'https://ambosspay.com',
        data: { type: 'amboss:checkout:status', status: 'expired' },
      }),
    )
    expect(await screen.findByText(/This checkout expired/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try checkout again' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy Lightning invoice' })).toBeTruthy()
  })
})
