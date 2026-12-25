import { LocationAdder } from './LocationAdder'
import { SavedLocations } from './SavedLocations'
import { useUserLocation } from '../hooks/useUserLocation'
import { useDistanceUnit } from '../hooks/useDistanceUnit'

export function LocationSettingsCard() {
  const { prefs, location, add, remove, setActive } = useUserLocation()
  const { unit, setUnit } = useDistanceUnit()
  return (
    <article className="panel stack" id="location">
      <h2>Your locations</h2>
      <p className="muted">
        Save a ZIP, city, or map spot on this device. Listings and Sell use the active place. Nothing is sent to a BFire
        server.
      </p>
      <div className="stack" id="distance-units">
        <h3>Distance units</h3>
        <p className="muted">Miles are the default. Switch to kilometers anytime; listing distances and meetup radii follow this choice.</p>
        <div className="seg-control" role="group" aria-label="Distance units">
          <button type="button" className={unit === 'mi' ? 'chip on tap' : 'chip tap'} aria-pressed={unit === 'mi'} onClick={() => setUnit('mi')}>
            Miles (mi)
          </button>
          <button type="button" className={unit === 'km' ? 'chip on tap' : 'chip tap'} aria-pressed={unit === 'km'} onClick={() => setUnit('km')}>
            Kilometers (km)
          </button>
        </div>
      </div>
      <LocationAdder
        origin={location}
        onAdd={(draft) => {
          add(draft)
          return true
        }}
      />
      <SavedLocations locations={prefs.locations} activeId={prefs.activeId} onSelect={setActive} onRemove={remove} />
    </article>
  )
}
