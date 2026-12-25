import { useCallback, useEffect, useState } from 'react'
import {
  addSavedLocation,
  clearUserLocation,
  loadLocationPrefs,
  loadUserLocation,
  removeSavedLocation,
  setActiveLocation,
  subscribeUserLocation,
  updateLocationPrefs,
  type LocationKind,
  type LocationPrefs,
  type UserLocation,
} from '../lib/userLocation'

export function useUserLocation() {
  const [prefs, setPrefs] = useState<LocationPrefs>(() => loadLocationPrefs())
  const [location, setLocation] = useState<UserLocation | null>(() => loadUserLocation())

  useEffect(
    () =>
      subscribeUserLocation(() => {
        setPrefs(loadLocationPrefs())
        setLocation(loadUserLocation())
      }),
    [],
  )

  const add = useCallback(
    (input: { label?: string; place: string; lat: number; lon: number; kind: LocationKind; zip?: string }) =>
      addSavedLocation(input),
    [],
  )
  const remove = useCallback((id: string) => removeSavedLocation(id), [])
  const setActive = useCallback((id: string | null) => setActiveLocation(id), [])
  const setRadiusKm = useCallback((radiusKm: number | null) => updateLocationPrefs({ radiusKm }), [])
  const setScope = useCallback((scope: LocationPrefs['scope']) => updateLocationPrefs({ scope }), [])
  const clear = useCallback(() => {
    clearUserLocation()
  }, [])

  return { prefs, location, add, remove, setActive, setRadiusKm, setScope, clear }
}
