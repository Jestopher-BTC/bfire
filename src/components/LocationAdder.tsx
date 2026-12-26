import { useEffect, useId, useRef, useState } from 'react'
import { MeetupMap } from './MeetupMap'
import { lookupZip, reversePlace, searchBuiltInPlaces, searchPlaces, type PlaceHit } from '../lib/placeSearch'
import { coarsenPoint } from '../lib/userLocation'
import type { LocationKind } from '../lib/userLocation'
import { useActionFeedback } from '../state/ActionFeedback'
import { InlineConfirm } from './InlineConfirm'

export type LocationDraft = {
  label?: string
  place: string
  lat: number
  lon: number
  kind: LocationKind
  zip?: string
}

export type PickedSpot = { lat: number; lon: number; label: string }

type Mode = 'zip' | 'city'

export function LocationAdder({
  busy = false,
  onAdd,
  compact = false,
  origin,
}: {
  busy?: boolean
  onAdd: (draft: LocationDraft) => Promise<boolean> | boolean
  compact?: boolean
  origin?: { lat: number; lon: number } | null
}) {
  const [mode, setMode] = useState<Mode>('zip')
  const [zip, setZip] = useState('')
  const [label, setLabel] = useState('')
  const [cityQuery, setCityQuery] = useState('')
  const [places, setPlaces] = useState<PlaceHit[]>([])
  const [selectedPlace, setSelectedPlace] = useState<PlaceHit | null>(null)
  const [searching, setSearching] = useState(false)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<PickedSpot | null>(null)
  const [pinLabel, setPinLabel] = useState('')
  const [localError, setLocalError] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const { notify } = useActionFeedback()
  const listId = useId()
  const seq = useRef(0)

  useEffect(() => {
    if (mode !== 'city') return
    const q = cityQuery.trim()
    if (selectedPlace && q === selectedPlace.label) return
    if (q.length < 2) {
      setPlaces([])
      return
    }
    const mine = ++seq.current
    setPlaces(searchBuiltInPlaces(q))
    setSearching(true)
    const timer = window.setTimeout(() => {
      void searchPlaces(q)
        .then((hits) => {
          if (mine === seq.current) setPlaces(hits)
        })
        .finally(() => {
          if (mine === seq.current) setSearching(false)
        })
    }, 180)
    return () => window.clearTimeout(timer)
  }, [cityQuery, mode, selectedPlace])

  async function finish(draft: LocationDraft): Promise<boolean> {
    setSaving(true)
    setSaved(false)
    try {
      const ok = await onAdd(draft)
      if (ok) {
        setZip('')
        setLabel('')
        setCityQuery('')
        setPlaces([])
        setSelectedPlace(null)
        setPicked(null)
        setPinLabel('')
        setPicking(false)
        setLocalError('')
        setSaved(true)
        notify('Saved ✓')
      }
      return ok
    } finally {
      setSaving(false)
    }
  }

  async function submitZip() {
    setLocalError('')
    if (!/^\d{5}$/.test(zip.trim())) {
      setLocalError('Enter a 5-digit US ZIP code.')
      return
    }
    const hit = await lookupZip(zip.trim())
    if (!hit) {
      setLocalError('That ZIP code could not be resolved. Try City & State, or pick a spot on the map.')
      return
    }
    await finish({
      label: label.trim() || undefined,
      place: hit.label,
      lat: hit.lat,
      lon: hit.lon,
      kind: 'zip',
      zip: zip.trim(),
    })
  }

  async function submitCity(place?: PlaceHit | null) {
    setLocalError('')
    let chosen = place ?? selectedPlace ?? (places.length === 1 ? places[0] : null)
    if (!chosen && cityQuery.trim().length >= 2) {
      const hits = await searchPlaces(cityQuery.trim())
      chosen = hits[0] ?? null
    }
    if (!chosen) {
      setLocalError(places.length > 1 ? 'Choose a city from the suggestions.' : 'Enter a city and state, e.g. Austin, TX.')
      return
    }
    await finish({
      label: label.trim() || undefined,
      place: chosen.label,
      lat: chosen.lat,
      lon: chosen.lon,
      kind: 'city',
    })
  }

  async function handlePick(lat: number, lon: number) {
    const point = coarsenPoint(lat, lon)
    setPicking(false)
    setPicked({ lat: point.lat, lon: point.lon, label: `${point.lat.toFixed(2)}, ${point.lon.toFixed(2)}` })
    setPinLabel('')
    try {
      const hit = await reversePlace(point.lat, point.lon)
      setPicked({ lat: point.lat, lon: point.lon, label: hit.label })
      setPinLabel('')
    } catch {
      // Keep the coarse coordinates if reverse lookup is offline.
    }
  }

  async function submitPin() {
    if (!picked) return
    setLocalError('')
    await finish({
      label: pinLabel.trim() || undefined,
      place: picked.label,
      lat: picked.lat,
      lon: picked.lon,
      kind: 'map',
    })
  }

  function useCurrentLocation() {
    setLocalError('')
    if (!navigator.geolocation) {
      setLocalError('This browser cannot share a current location.')
      return
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const point = coarsenPoint(position.coords.latitude, position.coords.longitude)
        void reversePlace(point.lat, point.lon).then((hit) =>
          finish({
            label: label.trim() || undefined,
            place: hit.label,
            lat: point.lat,
            lon: point.lon,
            kind: 'gps',
          }),
        )
      },
      () => setLocalError('Current location was not available. Use a ZIP, city, or the map instead.'),
      { enableHighAccuracy: false, maximumAge: 300000, timeout: 8000 },
    )
  }

  const disabled = busy || saving

  if (picked) {
    return (
      <div className="location-adder stack">
        <p className="hint">
          Picked on map: {picked.lat.toFixed(3)}, {picked.lon.toFixed(3)}
        </p>
        <input
          placeholder="Label (e.g. Cabin)"
          aria-label="Label for the picked location"
          value={pinLabel}
          maxLength={40}
          onChange={(event) => setPinLabel(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submitPin()
          }}
        />
        <div className="role-switch">
          <button type="button" className="primary tap" onClick={() => void submitPin()} disabled={disabled}>
            {saving ? 'Saving…' : saved ? 'Saved ✓' : 'Save this spot'}
          </button>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              setPicked(null)
              setPicking(true)
            }}
            disabled={disabled}
          >
            Pick again
          </button>
          <button
            type="button"
            className="ghost tap"
            onClick={() => {
              setPicked(null)
              setPinLabel('')
            }}
            disabled={disabled}
          >
            Cancel
          </button>
        </div>
        {localError ? <p className="error">{localError}</p> : null}
      </div>
    )
  }

  if (picking) {
    return (
      <div className="location-adder stack">
        <p className="muted">Tap the map to choose an approximate spot. BFire stores a coarse pin, never a street address.</p>
        <MeetupMap
          center={origin ?? { lat: 37.77, lon: -122.42 }}
          pin={null}
          onPick={(lat, lng) => void handlePick(lat, lng)}
          height={220}
        />
        <button type="button" className="ghost tap" onClick={() => setPicking(false)}>
          Cancel
        </button>
      </div>
    )
  }

  return (
    <div className={`location-adder stack${compact ? ' compact' : ''}`}>
      <div className="seg-control location-mode" role="group" aria-label="How to add a location">
        <button type="button" className={mode === 'zip' ? 'chip on tap' : 'chip tap'} aria-pressed={mode === 'zip'} onClick={() => setMode('zip')}>
          ZIP code
        </button>
        <button type="button" className={mode === 'city' ? 'chip on tap' : 'chip tap'} aria-pressed={mode === 'city'} onClick={() => setMode('city')}>
          City & State
        </button>
        <button type="button" className="chip tap" onClick={() => setPicking(true)}>
          Pick on map
        </button>
      </div>

      {mode === 'zip' ? (
        <div className="zip-add-row">
          <input
            inputMode="numeric"
            maxLength={5}
            placeholder="5-digit US ZIP"
            aria-label="5-digit US ZIP code"
            value={zip}
            onChange={(event) => setZip(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitZip()
            }}
          />
          <input
            placeholder="Label (e.g. Home)"
            aria-label="Optional label"
            maxLength={40}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitZip()
            }}
          />
        </div>
      ) : (
        <div className="zip-add-row city-add-row">
          <div className="city-search">
            <input
              placeholder="City, State (e.g. Austin, TX)"
              aria-label="City and state"
              role="combobox"
              aria-expanded={places.length > 0}
              aria-controls={listId}
              autoComplete="off"
              value={cityQuery}
              onChange={(event) => {
                setCityQuery(event.target.value)
                setSelectedPlace(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submitCity(selectedPlace ?? places[0])
              }}
            />
            {places.length > 0 && !selectedPlace ? (
              <ul className="city-suggestions" id={listId} role="listbox">
                {places.map((place) => (
                  <li key={`${place.label}-${place.lat}-${place.lon}`} role="option" aria-selected={false}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPlace(place)
                        setCityQuery(place.label)
                      }}
                    >
                      {place.label}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {searching && places.length === 0 ? <span className="muted city-searching">Searching…</span> : null}
          </div>
          <input
            placeholder="Label (optional)"
            aria-label="Optional label"
            maxLength={40}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submitCity()
            }}
          />
        </div>
      )}
      <div className="role-switch">
        <button type="button" className="primary tap" onClick={() => void (mode === 'zip' ? submitZip() : submitCity())} disabled={disabled}>
          {saving ? 'Saving…' : saved ? 'Saved ✓' : 'Add location'}
        </button>
        <button type="button" className="ghost tap" onClick={useCurrentLocation} disabled={disabled}>
          Use my current location
        </button>
      </div>
      <p className="muted">Saved on this device only. Place search uses a built-in city list, with OpenStreetMap when you are online.</p>
      {saved ? <InlineConfirm message="Saved ✓" /> : null}
      {localError ? <p className="error">{localError}</p> : null}
    </div>
  )
}
