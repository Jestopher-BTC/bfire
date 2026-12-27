/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { useState } from 'react'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { bytesToHex } from '../src/lib/bytes'
import { TradeStepper } from '../src/components/TradeStepper'
import { DeliveryPhotoGallery, DeliveryPhotoPicker } from '../src/components/DeliveryPhotos'
import { sampleListings } from '../src/sandbox/samples'
import { applyLocalAction, createOfferTrade, offerBodyFor } from '../src/protocol/tradeRuntime'
import type { Role, StoredTrade } from '../src/types'

const TINY_JPEG =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

vi.mock('../src/lib/deliveryPhoto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/deliveryPhoto')>()
  return {
    ...actual,
    compressDeliveryPhoto: vi.fn(async () => TINY_JPEG),
  }
})

const listing = sampleListings()[0]

afterEach(() => {
  cleanup()
})

function practice(): StoredTrade {
  const buyer = generateSecretKey()
  const seller = generateSecretKey()
  return createOfferTrade({
    listing,
    tradeId: 'trade_delivery_photos_ui',
    session: null,
    demo: true,
    userRole: 'buyer',
    actors: {
      buyerSecret: bytesToHex(buyer),
      sellerSecret: bytesToHex(seller),
      buyerPubkey: getPublicKey(buyer),
      sellerPubkey: listing.pubkey,
      buyerArkSecret: bytesToHex(generateSecretKey()),
      sellerArkSecret: bytesToHex(generateSecretKey()),
      buyerArkPk: getPublicKey(generateSecretKey()),
      sellerArkPk: getPublicKey(generateSecretKey()),
      buyerTradePubkey: getPublicKey(buyer),
      sellerTradePubkey: getPublicKey(seller),
    },
    buyerLud16: 'buyer@wallet.com',
    sellerLud16: 'seller@wallet.com',
  })
}

function lockedTrade(): StoredTrade {
  let stored = practice()
  stored = applyLocalAction(stored, null, 'buyer', 'trade.offer', offerBodyFor(stored, null)).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.accept', {}).stored
  stored = applyLocalAction(stored, null, 'buyer', 'trade.fund_psbt', { role: 'buyer' }).stored
  stored = applyLocalAction(stored, null, 'seller', 'trade.fund_psbt', { role: 'seller' }).stored
  const timeoutAt = (stored.trade.acceptedAt ?? 1) + stored.trade.listing.timeoutSec
  return applyLocalAction(stored, null, 'seller', 'trade.fund_finalize', { timeoutAt }).stored
}

function Harness({ initial, startRole }: { initial: StoredTrade; startRole: Role }) {
  const [stored, setStored] = useState(initial)
  const [role, setRole] = useState<Role>(startRole)
  return (
    <MemoryRouter>
      <button type="button" onClick={() => setRole('buyer')}>
        Buyer
      </button>
      <button type="button" onClick={() => setRole('seller')}>
        Seller
      </button>
      <TradeStepper
        trade={stored.trade}
        role={role}
        actions={{
          onHandoff: (mode, details, photos) => {
            setStored((current) =>
              applyLocalAction(current, null, 'seller', 'trade.fulfill', {
                mode,
                details,
                ...(photos ? { photos } : {}),
              }).stored,
            )
          },
        }}
      />
    </MemoryRouter>
  )
}

describe('delivery photo trade UI', () => {
  it('lets the seller attach photos and shows them to buyer and seller', async () => {
    const user = userEvent.setup()
    render(<Harness initial={lockedTrade()} startRole="seller" />)

    expect(screen.getByLabelText('Delivery photo(s) (optional)')).toBeTruthy()
    expect(screen.getByText('Stays private inside this encrypted trade (up to 3 photos). Helps the buyer spot the drop-off.')).toBeTruthy()

    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'porch.jpg', { type: 'image/jpeg' })
    await user.upload(screen.getByLabelText('Delivery photo(s) (optional)'), file)
    expect(await screen.findByAltText('Selected delivery photo 1 of 1')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Add handoff update (optional)' }))
    await user.click(screen.getByRole('button', { name: 'Confirm handoff' }))

    expect(screen.getByAltText('Selected delivery photo 1 of 1')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Buyer' }))
    expect(screen.getByAltText('Delivery photo 1 of 1')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Open delivery photo 1 of 1' }))
    expect(screen.getByRole('dialog', { name: 'Delivery photo 1 of 1' })).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Delivery photo 1 of 1' })).toBeNull()
  })

  it('adds and removes picker photos and opens or closes the lightbox', async () => {
    const user = userEvent.setup()
    function PickerHarness() {
      const [photos, setPhotos] = useState<string[]>([])
      return (
        <>
          <DeliveryPhotoPicker photos={photos} onChange={setPhotos} />
          <DeliveryPhotoGallery photos={photos} />
        </>
      )
    }
    render(<PickerHarness />)
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'porch.jpg', { type: 'image/jpeg' })
    await user.upload(screen.getByLabelText('Delivery photo(s) (optional)'), file)
    expect(await screen.findByAltText('Selected delivery photo 1 of 1')).toBeTruthy()
    expect(screen.getByAltText('Delivery photo 1 of 1')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Open delivery photo 1 of 1' }))
    expect(screen.getByRole('dialog', { name: 'Delivery photo 1 of 1' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.queryByAltText('Selected delivery photo 1 of 1')).toBeNull()
    expect(screen.queryByAltText('Delivery photo 1 of 1')).toBeNull()
  })

  it('does not render hostile photo URLs', () => {
    render(
      <MemoryRouter>
        <TradeStepper
          trade={{
            ...lockedTrade().trade,
            shipped: true,
            stage: 'handoff',
            handoffPhotos: ['javascript:alert(1)', 'https://evil.example/door.jpg', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='],
          }}
          role="buyer"
          actions={{}}
        />
      </MemoryRouter>,
    )
    expect(screen.queryByAltText(/Delivery photo/)).toBeNull()
    expect(document.querySelector('img[src^="javascript:"]')).toBeNull()
    expect(document.querySelector('img[src^="https://evil"]')).toBeNull()
  })
})
