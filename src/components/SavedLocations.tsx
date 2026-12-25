import { locationDisplayName, type SavedLocation } from '../lib/userLocation'

export function SavedLocations({
  locations,
  activeId,
  onSelect,
  onRemove,
}: {
  locations: SavedLocation[]
  activeId: string | null
  onSelect: (id: string) => void
  onRemove: (id: string) => void
}) {
  if (!locations.length) {
    return <p className="muted">No saved locations yet. Add a ZIP, a city, or a spot on the map.</p>
  }
  return (
    <div className="saved-locations stack">
      {locations.map((location) => (
        <div className={location.id === activeId ? 'saved-location on' : 'saved-location'} key={location.id}>
          <button type="button" className="saved-location-focus tap" onClick={() => onSelect(location.id)}>
            <strong>{locationDisplayName(location)}</strong>
            <span className="muted">
              {location.kind === 'zip' && location.zip ? `ZIP ${location.zip}` : location.place}
            </span>
          </button>
          <button type="button" className="ghost tap" onClick={() => onRemove(location.id)}>
            Remove
          </button>
        </div>
      ))}
    </div>
  )
}
