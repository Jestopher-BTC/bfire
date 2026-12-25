const W3W_WORD = '[a-z]+'
const W3W_RE = new RegExp(`^(?:\\/\\/\\/)?(${W3W_WORD})\\.(${W3W_WORD})\\.(${W3W_WORD})$`, 'i')

export interface What3WordsAddress {
  words: string
  display: string
  url: string
}

export function parseWhat3Words(value: string | null | undefined): What3WordsAddress | null {
  if (!value) return null
  const trimmed = value.trim()
  const match = trimmed.match(W3W_RE)
  if (!match) return null
  const words = `${match[1].toLowerCase()}.${match[2].toLowerCase()}.${match[3].toLowerCase()}`
  return {
    words,
    display: `///${words}`,
    url: `https://w3w.co/${words}`,
  }
}

export function isWhat3Words(value: string | null | undefined): boolean {
  return parseWhat3Words(value) !== null
}

export function extractWhat3Words(text: string): What3WordsAddress | null {
  const match = text.match(/\/\/\/[a-z]+\.[a-z]+\.[a-z]+/i) ?? text.match(/\b[a-z]+\.[a-z]+\.[a-z]+\b/i)
  return match ? parseWhat3Words(match[0]) : null
}

export function openStreetMapUrl(lat: number, lng: number): string {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`
}

export function isFiniteCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function parseCoordinatePair(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const nextLat = typeof lat === 'string' ? Number(lat) : lat
  const nextLng = typeof lng === 'string' ? Number(lng) : lng
  if (!isFiniteCoordinate(nextLat) || !isFiniteCoordinate(nextLng)) return null
  if (nextLat < -90 || nextLat > 90 || nextLng < -180 || nextLng > 180) return null
  return { lat: nextLat, lng: nextLng }
}
