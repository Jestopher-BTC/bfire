import { useCallback, useEffect, useState } from 'react'
import {
  loadDistanceUnit,
  saveDistanceUnit,
  subscribeDistanceUnit,
  type DistanceUnit,
} from '../lib/distanceUnits'
import { loadLocationPrefs, updateLocationPrefs } from '../lib/userLocation'
import { snapBrowseRadiusKm } from '../lib/distanceUnits'

export function useDistanceUnit() {
  const [unit, setUnitState] = useState<DistanceUnit>(() => loadDistanceUnit())

  useEffect(() => subscribeDistanceUnit(() => setUnitState(loadDistanceUnit())), [])

  const setUnit = useCallback((next: DistanceUnit) => {
    const saved = saveDistanceUnit(next)
    const prefs = loadLocationPrefs()
    if (prefs.radiusKm != null) updateLocationPrefs({ radiusKm: snapBrowseRadiusKm(prefs.radiusKm, saved) })
    return saved
  }, [])

  return { unit, setUnit }
}
