/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { SellPage } from '../src/pages/Sell'

const fetchListings = vi.fn(async () => [] as NostrEvent[])
const publishEvent = vi.fn(async (event: NostrEvent) => ({
  ok: ['wss://relay.example'],
  failed: [],
  reasons: {},
  event,
}))
const fetchListingByShareId = vi.fn(async () => null)
const onRelayReconnect = vi.fn(() => () => {})
const uploadBlobToBlossom = vi.fn(async () => ({
  url: 'https://blossom.primal.net/uploaded.jpg',
  sha256: 'aa'.repeat(32),
  server: 'https://blossom.primal.net',
  descriptor: { url: 'https://blossom.primal.net/uploaded.jpg', sha256: 'aa'.repeat(32) },
}))
const optimizeListingPhoto = vi.fn(async (file: File) => file)

vi.mock('../src/nostr/relays', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/relays')>()
  return {
    ...actual,
    fetchListings: (...args: unknown[]) => fetchListings(...args),
    publishEvent: (...args: unknown[]) => publishEvent(...args),
    fetchListingByShareId: (...args: unknown[]) => fetchListingByShareId(...args),
    queryEvents: async () => [],
    onRelayReconnect: (...args: unknown[]) => onRelayReconnect(...args),
  }
})

vi.mock('../src/nostr/blossom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/nostr/blossom')>()
  return {
    ...actual,
    uploadBlobToBlossom: (...args: unknown[]) => uploadBlobToBlossom(...args),
  }
})

vi.mock('../src/lib/photo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/photo')>()
  return {
    ...actual,
    optimizeListingPhoto: (...args: unknown[]) => optimizeListingPhoto(...(args as [File])),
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
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  uploadBlobToBlossom.mockClear()
  optimizeListingPhoto.mockClear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('Sell multi-photo composer', () => {
  it('previews pasted https photos, reorders the cover, and removes a photo', async () => {
    const user = userEvent.setup()
    renderSell()

    const urlField = screen.getByPlaceholderText('https://…')
    await user.type(urlField, 'https://blossom.primal.net/one.jpg')
    await user.click(screen.getByRole('button', { name: 'Add photo URL' }))
    await user.type(urlField, 'https://cdn.satellite.earth/two.jpg')
    await user.click(screen.getByRole('button', { name: 'Add photo URL' }))

    expect(screen.getByText('Cover')).toBeTruthy()
    const photos = () => [...document.querySelectorAll('.photo-composer-item img')]
    expect(photos()[0]?.getAttribute('src')).toBe('https://blossom.primal.net/one.jpg')
    expect(photos()[1]?.getAttribute('src')).toBe('https://cdn.satellite.earth/two.jpg')

    await user.click(screen.getAllByRole('button', { name: 'Make cover' })[1]!)
    expect(photos()[0]?.getAttribute('src')).toBe('https://cdn.satellite.earth/two.jpg')

    await user.click(screen.getAllByRole('button', { name: 'Move photo right' })[0]!)
    expect(photos()[0]?.getAttribute('src')).toBe('https://blossom.primal.net/one.jpg')

    await user.click(screen.getAllByRole('button', { name: 'Remove' })[0]!)
    expect(photos()).toHaveLength(1)
    expect(photos()[0]?.getAttribute('src')).toBe('https://cdn.satellite.earth/two.jpg')
  })

  it('uploads picked files and keeps the rest of the form after a server rejection', async () => {
    const user = userEvent.setup()
    renderSell()
    await user.type(screen.getByPlaceholderText('Brand and model'), 'Film camera')

    const file = new File([new Uint8Array([1, 2, 3])], 'camera.jpg', { type: 'image/jpeg' })
    const input = screen.getByLabelText('Choose listing photo(s)') as HTMLInputElement
    await user.upload(input, file)
    expect(await screen.findByText('Cover')).toBeTruthy()
    expect(document.querySelector('.photo-composer-item img')?.getAttribute('src')).toBe(
      'https://blossom.primal.net/uploaded.jpg',
    )

    uploadBlobToBlossom.mockRejectedValueOnce(new Error('The photo server rejected the upload (500).'))
    await user.upload(screen.getByLabelText('Choose listing photo(s)'), new File([new Uint8Array([4, 5, 6])], 'side.jpg', { type: 'image/jpeg' }))
    expect(await screen.findByText('The photo server rejected the upload (500).')).toBeTruthy()
    expect((screen.getByPlaceholderText('Brand and model') as HTMLInputElement).value).toBe('Film camera')
    expect(document.querySelector('.photo-composer-item img')?.getAttribute('src')).toBe(
      'https://blossom.primal.net/uploaded.jpg',
    )
  })
})
