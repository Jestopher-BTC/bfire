import { readFileSync } from 'node:fs'

export function isEnoent(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT')
}

export function readJsonFile(path: string): { missing: true } | { missing: false; value: unknown } {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch (error) {
    if (isEnoent(error)) return { missing: true }
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Could not read ${path}: ${detail}`)
  }
  try {
    return { missing: false, value: JSON.parse(raw) as unknown }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Malformed JSON in ${path}: ${detail}`)
  }
}

export function requireJsonObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must contain a JSON object.`)
  }
  return value as Record<string, unknown>
}
