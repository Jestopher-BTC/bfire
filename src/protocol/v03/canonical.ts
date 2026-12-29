import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8 } from '../../lib/bytes'

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }
export type JsonObject = { [key: string]: Json }

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isUint(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && !Object.is(value, -0)
}

export function isHex32(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

/** Reports a key outside `allowed`, or a missing key from `required`. Protocol objects are closed sets. */
export function closedSetError(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): string | null {
  for (const key of required) if (!Object.hasOwn(value, key)) return `Missing field: ${key}`
  for (const key of Object.keys(value)) {
    if (!required.includes(key) && !optional.includes(key)) return `Unknown field: ${key}`
  }
  return null
}

/**
 * RFC 8785 for the protocol's value types. Numbers must be safe non-negative integers,
 * so number formatting cannot differ between languages. Keys sort by UTF-16 code unit.
 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'string') {
    if (/\p{Surrogate}/u.test(value)) throw new Error('Protocol strings must be valid Unicode')
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    if (!isUint(value)) throw new Error('Protocol numbers must be whole and in the safe range')
    return String(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((key) => `${canonicalize(key)}:${canonicalize(value[key])}`)
      .join(',')}}`
  }
  throw new Error('Value is not protocol JSON')
}

export function hashHex(value: unknown): string {
  return bytesToHex(sha256(utf8(canonicalize(value))))
}
