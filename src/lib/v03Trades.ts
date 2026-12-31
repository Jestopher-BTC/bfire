import { loadJson, saveJson } from './storage'

const KEY = 'v03Trades'
const listeners = new Set<() => void>()

function applyQuery(): void {
  if (typeof window === 'undefined') return
  const value = new URLSearchParams(window.location.search).get('v03Trades')
  if (value === '1' || value === 'true') saveJson(KEY, true)
  if (value === '0' || value === 'false') saveJson(KEY, false)
}

/** Off by default. The live v0.2 app stays the same until a tester turns this on. */
export function v03TradesOn(): boolean {
  applyQuery()
  return loadJson<boolean>(KEY, false) === true
}

export function setV03Trades(on: boolean): void {
  saveJson(KEY, on)
  for (const listener of listeners) listener()
}

export function subscribeV03Trades(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
