const MAX_PATH = 120
const MAX_UA = 80

export function truncateLogField(value: string, max: number): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= max) return compact
  return `${compact.slice(0, Math.max(1, max - 1))}…`
}

export function formatRequestLog(input: {
  method: string
  path: string
  status: number
  durationMs: number
  cache?: 'hit' | 'miss'
  userAgent?: string
}): string {
  const method = truncateLogField(input.method || 'GET', 8)
  const path = truncateLogField(input.path || '/', MAX_PATH)
  const ua = truncateLogField(input.userAgent || '-', MAX_UA).replace(/"/g, "'")
  const cache = input.cache ? ` cache=${input.cache}` : ''
  return `${method} ${path} ${input.status} ${Math.max(0, Math.round(input.durationMs))}ms${cache} ua="${ua}"`
}

export function logRequest(line: string): void {
  console.log(line)
}
