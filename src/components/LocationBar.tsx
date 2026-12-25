import { useState } from 'react'
import { LocationAdder } from './LocationAdder'
import { SavedLocations } from './SavedLocations'
import { useUserLocation } from '../hooks/useUserLocation'
import { locationDisplayName } from '../lib/userLocation'
import { browseRadiusOptions, radiusMatches } from '../lib/distanceUnits'
import { useDistanceUnit } from '../hooks/useDistanceUnit'

export function LocationBar({
  shown,
  total,
  filterActive,
  filterSummary,
  onShowAll,
}: {
  shown: number
  total: number
  filterActive: boolean
  filterSummary: string
  onShowAll: () => void
}) {
  const { prefs, location, add, remove, setActive, setRadiusKm, setScope } = useUserLocation()
  const { unit, setUnit } = useDistanceUnit()
  const [open, setOpen] = useState(false)
  const active = prefs.locations.find((item) => item.id === prefs.activeId) ?? null
  const radiusOptions = browseRadiusOptions(unit)

  return (
    <div className="location-bar panel stack">
      <div className="location-bar-row">
        <button type="button" className="location-bar-toggle tap" onClick={() => setOpen((value) => !value)}>
          <span className="kicker">Location</span>
          <strong>{active ? locationDisplayName(active) : 'Anywhere'}</strong>
        </button>
        <div className="seg-control" role="group" aria-label="Listing scope">
          <button
            type="button"
            className={prefs.scope === 'all' ? 'chip on tap' : 'chip tap'}
            aria-pressed={prefs.scope === 'all'}
            onClick={() => setScope('all')}
          >
            All
          </button>
          <button
            type="button"
            className={prefs.scope === 'nearby' ? 'chip on tap' : 'chip tap'}
            aria-pressed={prefs.scope === 'nearby'}
            disabled={!location}
            onClick={() => setScope('nearby')}
          >
            Nearby
          </button>
        </div>
        <div className="seg-control" role="group" aria-label="Distance units">
          <button type="button" className={unit === 'mi' ? 'chip on tap' : 'chip tap'} aria-pressed={unit === 'mi'} onClick={() => setUnit('mi')}>
            mi
          </button>
          <button type="button" className={unit === 'km' ? 'chip on tap' : 'chip tap'} aria-pressed={unit === 'km'} onClick={() => setUnit('km')}>
            km
          </button>
        </div>
      </div>

      {location && prefs.scope === 'nearby' ? (
        <div className="filter-pills" role="group" aria-label="Distance radius">
          {radiusOptions.map((option) => (
            <button
              key={option.label}
              type="button"
              className={radiusMatches(prefs.radiusKm, option.km) ? 'chip on tap' : 'chip tap'}
              onClick={() => setRadiusKm(option.km)}
            >
              {option.label}
            </button>
          ))}
          <button
            type="button"
            className={prefs.radiusKm == null ? 'chip on tap' : 'chip tap'}
            onClick={() => setRadiusKm(null)}
          >
            Anywhere
          </button>
        </div>
      ) : null}

      {filterActive ? (
        <div className="feed-filter-status" role="status" aria-live="polite">
          <span>
            Filtered: {filterSummary} · {shown} of {total}
          </span>
          <button type="button" className="ghost tap" onClick={onShowAll}>
            Show all
          </button>
        </div>
      ) : null}

      {open ? (
        <div className="stack location-bar-panel">
          <LocationAdder
            compact
            origin={location}
            onAdd={(draft) => {
              add(draft)
              return true
            }}
          />
          <SavedLocations
            locations={prefs.locations}
            activeId={prefs.activeId}
            onSelect={(id) => {
              setActive(id)
              setScope('nearby')
            }}
            onRemove={remove}
          />
        </div>
      ) : null}
    </div>
  )
}
