import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { searchPlacesDetailed, type PlaceHit, type PlaceSearchDetail } from '../lib/placeSearch'

const DEBOUNCE_MS = 350

export function LocationSearchInput({
  value,
  onChange,
  onPick,
  label,
  placeholder = 'Search a city, neighborhood, or place',
  disabled = false,
  coarsen = true,
  detail = 'place',
  inputAriaLabel,
}: {
  value: string
  onChange: (value: string) => void
  onPick?: (hit: PlaceHit) => void
  label?: string
  placeholder?: string
  disabled?: boolean
  coarsen?: boolean
  detail?: PlaceSearchDetail
  inputAriaLabel?: string
}) {
  const listId = useId()
  const inputId = useId()
  const [hits, setHits] = useState<PlaceHit[]>([])
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [active, setActive] = useState(-1)
  const [offlineHint, setOfflineHint] = useState(false)
  const [focused, setFocused] = useState(false)
  const seq = useRef(0)
  const skipSearch = useRef(false)

  useEffect(() => {
    if (skipSearch.current) {
      skipSearch.current = false
      return
    }
    const query = value.trim()
    if (!focused || query.length < 2) {
      seq.current += 1
      setHits([])
      setOpen(false)
      setLoading(false)
      setActive(-1)
      if (!focused) setOfflineHint(false)
      return
    }
    const mine = ++seq.current
    const controller = new AbortController()
    setLoading(true)
    const timer = window.setTimeout(() => {
      void searchPlacesDetailed(query, {
        signal: controller.signal,
        limit: 5,
        coarsen,
        detail,
      })
        .then((result) => {
          if (mine !== seq.current || controller.signal.aborted) return
          setHits(result.hits)
          setOpen(result.hits.length > 0)
          setActive(-1)
          setOfflineHint(result.offline)
        })
        .catch(() => {
          if (mine !== seq.current || controller.signal.aborted) return
          setHits([])
          setOpen(false)
          setOfflineHint(true)
        })
        .finally(() => {
          if (mine === seq.current) setLoading(false)
        })
    }, DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [coarsen, detail, focused, value])

  function pick(hit: PlaceHit) {
    skipSearch.current = true
    onChange(hit.label)
    onPick?.(hit)
    setHits([])
    setOpen(false)
    setActive(-1)
    setLoading(false)
  }

  function clear() {
    skipSearch.current = true
    onChange('')
    setHits([])
    setOpen(false)
    setActive(-1)
    setLoading(false)
    setOfflineHint(false)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      if (!hits.length) return
      event.preventDefault()
      setOpen(true)
      setActive((index) => (index < 0 ? 0 : (index + 1) % hits.length))
      return
    }
    if (event.key === 'ArrowUp') {
      if (!hits.length) return
      event.preventDefault()
      setOpen(true)
      setActive((index) => (index <= 0 ? hits.length - 1 : index - 1))
      return
    }
    if (event.key === 'Enter' && open && hits.length) {
      event.preventDefault()
      pick(hits[active >= 0 ? active : 0]!)
      return
    }
    if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  const field = (
    <div className="location-search">
      <div className="location-search-field">
        <input
          id={inputId}
          role="combobox"
          aria-label={inputAriaLabel ?? label ?? 'Search location'}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            window.setTimeout(() => {
              setFocused(false)
              setOpen(false)
            }, 120)
          }}
          onKeyDown={onKeyDown}
        />
        {value ? (
          <button type="button" className="location-search-clear tap" onClick={clear} disabled={disabled} aria-label="Clear location">
            Clear
          </button>
        ) : null}
      </div>
      {loading ? (
        <p className="muted location-search-status" role="status">
          Searching places…
        </p>
      ) : null}
      {offlineHint && !loading ? (
        <p className="muted location-search-status">Place search is offline. You can still type a meetup location.</p>
      ) : null}
      {open && hits.length > 0 ? (
        <ul className="city-suggestions location-search-list" id={listId} role="listbox">
          {hits.map((hit, index) => (
            <li key={`${hit.label}-${hit.lat}-${hit.lon}`} id={`${listId}-${index}`} role="option" aria-selected={index === active}>
              <button
                type="button"
                className={index === active ? 'on' : undefined}
                onMouseEnter={() => setActive(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(hit)}
              >
                {hit.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )

  if (!label) return field
  return (
    <div className="location-search-label">
      <label htmlFor={inputId}>{label}</label>
      {field}
    </div>
  )
}
