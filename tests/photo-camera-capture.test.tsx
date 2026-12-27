/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import type { Event as NostrEvent } from 'nostr-tools'
import { AppStateProvider } from '../src/state/AppState'
import { SellPage } from '../src/pages/Sell'
import { DeliveryPhotoPicker } from '../src/components/DeliveryPhotos'
import { MAX_DELIVERY_PHOTOS, MAX_LISTING_PHOTOS } from '../src/protocol/constants'

const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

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
const compressDeliveryPhoto = vi.fn(async () => TINY_JPEG)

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

vi.mock('../src/lib/deliveryPhoto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/deliveryPhoto')>()
  return {
    ...actual,
    compressDeliveryPhoto: (...args: unknown[]) => compressDeliveryPhoto(...args),
  }
})

function jpegFile(name = 'image.jpg') {
  return new File([new Uint8Array([0xff, 0xd8, 0xff])], name, { type: 'image/jpeg' })
}

function renderSell() {
  return render(
    <AppStateProvider>
      <MemoryRouter>
        <SellPage />
      </MemoryRouter>
    </AppStateProvider>,
  )
}

function DeliveryHarness() {
  const [photos, setPhotos] = useState<string[]>([])
  return <DeliveryPhotoPicker photos={photos} onChange={setPhotos} />
}

function cameraInput(label: string) {
  return screen.getByLabelText(label) as HTMLInputElement
}

function libraryInput(label: string) {
  return screen.getByLabelText(label) as HTMLInputElement
}

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('bfire:schemaVersion', JSON.stringify('0.2'))
  fetchListings.mockReset()
  fetchListings.mockImplementation(async () => [])
  uploadBlobToBlossom.mockClear()
  optimizeListingPhoto.mockClear()
  compressDeliveryPhoto.mockClear()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('listing photo camera capture', () => {
  it('exposes a camera input and a gallery input without locking out the library', () => {
    renderSell()

    const camera = cameraInput('Take listing photo')
    const library = libraryInput('Choose listing photo(s)')

    expect(camera.getAttribute('accept')).toBe('image/*')
    expect(camera.getAttribute('capture')).toBe('environment')
    expect(camera.hasAttribute('multiple')).toBe(false)

    expect(library.getAttribute('accept')).toBe('image/*')
    expect(library.hasAttribute('capture')).toBe(false)
    expect(library.multiple).toBe(true)

    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Photo library' })).toBeTruthy()
  })

  it('attaches a camera photo through the same compress and preview flow, then resets for the next capture', async () => {
    const user = userEvent.setup()
    renderSell()
    const camera = cameraInput('Take listing photo')

    await user.upload(camera, jpegFile('image.jpg'))
    expect(await screen.findByText('Cover')).toBeTruthy()
    expect(optimizeListingPhoto).toHaveBeenCalledTimes(1)
    expect(uploadBlobToBlossom).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.photo-composer-item img')?.getAttribute('src')).toBe(
      'https://blossom.primal.net/uploaded.jpg',
    )
    expect(camera.value).toBe('')

    await user.upload(cameraInput('Take listing photo'), jpegFile('image.jpg'))
    await waitFor(() => {
      expect(document.querySelectorAll('.photo-composer-item img')).toHaveLength(2)
    })
    expect(optimizeListingPhoto).toHaveBeenCalledTimes(2)
    expect(cameraInput('Take listing photo').value).toBe('')
  })

  it('disables camera and library actions when the listing photo limit is reached', async () => {
    const user = userEvent.setup()
    renderSell()
    const library = libraryInput('Choose listing photo(s)')
    const files = Array.from({ length: MAX_LISTING_PHOTOS }, (_, index) => jpegFile(`photo-${index + 1}.jpg`))

    await user.upload(library, files)
    await waitFor(() => {
      expect(document.querySelectorAll('.photo-composer-item img')).toHaveLength(MAX_LISTING_PHOTOS)
    })

    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Photo library' }) as HTMLButtonElement).disabled).toBe(true)
    expect(cameraInput('Take listing photo').disabled).toBe(true)
    expect(libraryInput('Choose listing photo(s)').disabled).toBe(true)
  })
})

describe('delivery photo camera capture', () => {
  it('exposes a camera input and a gallery input without locking out the library', () => {
    render(<DeliveryHarness />)

    const camera = cameraInput('Take delivery photo')
    const library = libraryInput('Choose delivery photo(s)')

    expect(camera.getAttribute('accept')).toBe('image/*')
    expect(camera.getAttribute('capture')).toBe('environment')
    expect(camera.hasAttribute('multiple')).toBe(false)

    expect(library.getAttribute('accept')).toBe('image/*')
    expect(library.hasAttribute('capture')).toBe(false)
    expect(library.multiple).toBe(true)

    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Photo library' })).toBeTruthy()
  })

  it('attaches a camera photo through the same compress and preview flow, then resets for the next capture', async () => {
    const user = userEvent.setup()
    render(<DeliveryHarness />)
    const camera = cameraInput('Take delivery photo')

    await user.upload(camera, jpegFile('image.jpg'))
    expect(await screen.findByAltText('Selected delivery photo 1 of 1')).toBeTruthy()
    expect(compressDeliveryPhoto).toHaveBeenCalledTimes(1)
    expect(camera.value).toBe('')

    await user.upload(cameraInput('Take delivery photo'), jpegFile('image.jpg'))
    expect(await screen.findByAltText('Selected delivery photo 2 of 2')).toBeTruthy()
    expect(compressDeliveryPhoto).toHaveBeenCalledTimes(2)
    expect(cameraInput('Take delivery photo').value).toBe('')
  })

  it('disables camera and library actions when the delivery photo limit is reached', async () => {
    const user = userEvent.setup()
    render(<DeliveryHarness />)
    const library = libraryInput('Choose delivery photo(s)')
    const files = Array.from({ length: MAX_DELIVERY_PHOTOS }, (_, index) => jpegFile(`drop-${index + 1}.jpg`))

    await user.upload(library, files)
    expect(await screen.findByAltText(`Selected delivery photo ${MAX_DELIVERY_PHOTOS} of ${MAX_DELIVERY_PHOTOS}`)).toBeTruthy()

    expect((screen.getByRole('button', { name: 'Take photo' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Photo library' }) as HTMLButtonElement).disabled).toBe(true)
    expect(cameraInput('Take delivery photo').disabled).toBe(true)
    expect(libraryInput('Choose delivery photo(s)').disabled).toBe(true)
  })
})
