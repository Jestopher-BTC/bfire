/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { LocationSearchInput } from '../src/components/LocationSearchInput'
import { clearPlaceCache, searchPlaces } from '../src/lib/placeSearch'
import type { PlaceHit } from '../src/lib/placeSearch'

function Harness({
  onPick,
  coarsen = false,
}: {
  onPick?: (hit: PlaceHit) => void
  coarsen?: boolean
}) {
  const [value, setValue] = useState('')
  return (
    <LocationSearchInput
      label="Meetup place"
      value={value}
      onChange={setValue}
      onPick={onPick}
      coarsen={coarsen}
      detail="place"
    />
  )
}

beforeEach(() => {
  clearPlaceCache()
})

afterEach(() => {
  cleanup()
  clearPlaceCache()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('searchable location picker', () => {
  it('debounces a Nominatim query and fills label plus coordinates when a result is picked', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      expect(url).toContain('https://nominatim.openstreetmap.org/search?')
      expect(url).toContain('format=json')
      expect(url).toContain('limit=5')
      expect(url).toContain('addressdetails=1')
      return new Response(
        JSON.stringify([
          {
            lat: '33.9912',
            lon: '-118.4711',
            name: 'Blue Bottle Coffee',
            display_name: 'Blue Bottle Coffee, Abbot Kinney Boulevard, Venice, Los Angeles, California, USA',
            address: { city: 'Los Angeles', state: 'California', country: 'USA' },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const onPick = vi.fn()
    const user = userEvent.setup()
    render(<Harness onPick={onPick} />)

    await user.type(screen.getByLabelText('Meetup place'), 'Blue Bottle')
    expect(await screen.findByRole('option', { name: /Blue Bottle Coffee/ })).toBeTruthy()
    expect(fetchMock).toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: /Blue Bottle Coffee/ }))
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({
        label: expect.stringMatching(/Blue Bottle Coffee/),
        lat: 33.9912,
        lon: -118.4711,
        source: 'nominatim',
      }),
    )
    expect((screen.getByLabelText('Meetup place') as HTMLInputElement).value).toMatch(/Blue Bottle Coffee/)
  })

  it('selects a suggestion with the keyboard', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify([
            {
              lat: '30.2672',
              lon: '-97.7431',
              name: 'Austin',
              display_name: 'Austin, Travis County, Texas, USA',
              address: { city: 'Austin', state: 'Texas', country: 'USA' },
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
    const onPick = vi.fn()
    const user = userEvent.setup()
    render(<Harness onPick={onPick} />)

    const input = screen.getByLabelText('Meetup place')
    await user.type(input, 'Austin')
    expect(await screen.findByRole('listbox')).toBeTruthy()
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onPick).toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect((input as HTMLInputElement).value.length).toBeGreaterThan(0)
  })

  it('falls back to free text when Nominatim is offline', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const onPick = vi.fn()
    const user = userEvent.setup()
    render(<Harness onPick={onPick} />)

    const input = screen.getByLabelText('Meetup place')
    await user.type(input, 'Blue Bottle Coffee on Abbot Kinney')
    await waitFor(() => {
      expect(screen.getByText(/still type a meetup location/i)).toBeTruthy()
    })
    expect((input as HTMLInputElement).value).toBe('Blue Bottle Coffee on Abbot Kinney')
    expect(onPick).not.toHaveBeenCalled()
  })

  it('aborts a stale Nominatim request when the query changes', async () => {
    const signals: AbortSignal[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal)
        return new Promise(() => {})
      }),
    )
    const user = userEvent.setup()
    render(<Harness />)
    const input = screen.getByLabelText('Meetup place')
    await user.type(input, 'Ven')
    await waitFor(() => expect(signals.length).toBeGreaterThan(0))
    await user.type(input, 'ice')
    await waitFor(() => expect(signals.some((signal) => signal.aborted)).toBe(true))
  })

  it('does not open suggestions until the field is focused', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })),
    )
    render(
      <LocationSearchInput label="City or area" value="San Francisco" onChange={() => {}} detail="city" />,
    )
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('keeps built-in city matches when the network lookup fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('offline')
      }),
    )
    const hits = await searchPlaces('Austin', { limit: 5, detail: 'city' })
    expect(hits[0]?.label).toMatch(/Austin/)
  })
})
