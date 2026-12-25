import type { Event as NostrEvent, EventTemplate } from 'nostr-tools'
import { BLOSSOM_AUTH_KIND, DEFAULT_BLOSSOM_SERVERS, RETIRED_BLOSSOM_SERVERS } from '../protocol/constants'
import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import { signEventWithSession } from './auth'
import type { Session } from '../types'

export const BLOSSOM_UPLOAD_TIMEOUT_MS = 30_000
export const BLOSSOM_AUTH_TTL_SEC = 300

export interface BlossomBlobDescriptor {
  url: string
  sha256: string
  size?: number
  type?: string
  uploaded?: number
}

export interface BlossomUploadResult {
  url: string
  sha256: string
  server: string
  descriptor: BlossomBlobDescriptor
}

export function isHttpsUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim())
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function normalizeBlossomServerUrl(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  if (!isHttpsUrl(trimmed)) return null
  return trimmed
}

export function defaultBlossomServers(): string[] {
  return [...DEFAULT_BLOSSOM_SERVERS]
}

export function isRetiredBlossomServer(value: string): boolean {
  const normalized = normalizeBlossomServerUrl(value)
  return Boolean(normalized && (RETIRED_BLOSSOM_SERVERS as readonly string[]).includes(normalized))
}

export function migrateBlossomServer(value: string | null | undefined): string {
  const normalized = typeof value === 'string' ? normalizeBlossomServerUrl(value) : null
  if (!normalized || isRetiredBlossomServer(normalized)) return DEFAULT_BLOSSOM_SERVERS[0]
  return normalized
}

export function loadBlossomServer(): string {
  const stored = loadJson<string | null>(STORAGE_KEYS.blossomServer, null)
  const migrated = migrateBlossomServer(stored)
  if (stored && migrated !== normalizeBlossomServerUrl(stored)) {
    saveJson(STORAGE_KEYS.blossomServer, migrated)
  }
  return migrated
}

export function saveBlossomServer(value: string): string {
  const normalized = normalizeBlossomServerUrl(value)
  if (!normalized) {
    throw new Error('Enter an https:// Blossom server URL.')
  }
  saveJson(STORAGE_KEYS.blossomServer, normalized)
  return normalized
}

export function blossomUploadServers(preferred = loadBlossomServer()): string[] {
  const servers = [preferred, ...DEFAULT_BLOSSOM_SERVERS]
    .map((item) => normalizeBlossomServerUrl(item))
    .filter((item): item is string => item !== null && !isRetiredBlossomServer(item))
  return [...new Set(servers)]
}

export function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return Array.from(view, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data)
  return bytesToHex(digest)
}

export function unsignedBlossomUploadAuth(sha256: string, now = Math.floor(Date.now() / 1000)): EventTemplate {
  return {
    kind: BLOSSOM_AUTH_KIND,
    created_at: now,
    content: 'Upload listing photo',
    tags: [
      ['t', 'upload'],
      ['x', sha256.toLowerCase()],
      ['expiration', String(now + BLOSSOM_AUTH_TTL_SEC)],
    ],
  }
}

export function encodeBlossomAuthHeader(event: NostrEvent): string {
  const json = JSON.stringify(event)
  const bytes = new TextEncoder().encode(json)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `Nostr ${btoa(binary)}`
}

export function decodeBlossomAuthHeader(header: string): NostrEvent {
  const token = header.replace(/^Nostr\s+/i, '').trim()
  const padded = token.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((token.length + 3) % 4)
  const json = atob(padded)
  return JSON.parse(json) as NostrEvent
}

export function parseBlossomUploadResponse(payload: unknown): BlossomBlobDescriptor {
  if (!payload || typeof payload !== 'object') {
    throw new Error('The photo server returned an unreadable response.')
  }
  const record = payload as Record<string, unknown>
  const url = typeof record.url === 'string' ? record.url.trim() : ''
  const sha256 = typeof record.sha256 === 'string' ? record.sha256.trim().toLowerCase() : ''
  if (!url || !isHttpsUrl(url)) {
    throw new Error('The photo server did not return an https:// image URL.')
  }
  return {
    url,
    sha256,
    size: typeof record.size === 'number' ? record.size : undefined,
    type: typeof record.type === 'string' ? record.type : undefined,
    uploaded: typeof record.uploaded === 'number' ? record.uploaded : undefined,
  }
}

export function blossomUploadErrorMessage(status: number, reason: string | null): string {
  const detail = reason?.trim() ? `: ${reason.trim()}` : ''
  if (status === 401 || status === 403) {
    return `The photo server rejected the upload${detail}. Try another server in Settings.`
  }
  if (status === 402) {
    return `The photo server requires payment before upload${detail}. Try another server in Settings.`
  }
  if (status === 413) return `That photo is too large for the upload server${detail}.`
  if (status === 415) return `The photo server does not accept that image type${detail}.`
  if (status === 429) return `The photo server is busy. Wait a moment and try again${detail}.`
  return `The photo server rejected the upload (${status}${detail}).`
}

function networkUploadError(server: string, error: unknown): Error {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return new Error(`The photo upload to ${server} timed out. Try again or paste an https:// image URL.`)
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new Error(`The photo upload to ${server} timed out. Try again or paste an https:// image URL.`)
  }
  const message = error instanceof Error ? error.message : 'Failed to fetch'
  if (/failed to fetch|networkerror|load failed|cors/i.test(message) || error instanceof TypeError) {
    return new Error(`Could not reach ${server} (${message}).`)
  }
  if (error instanceof Error) return error
  return new Error(`Could not upload that photo to ${server}.`)
}

async function putBlob(
  server: string,
  blob: Blob,
  authorization: string,
  timeoutMs: number,
): Promise<BlossomBlobDescriptor> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${server}/upload`, {
      method: 'PUT',
      headers: {
        Authorization: authorization,
        'Content-Type': blob.type || 'application/octet-stream',
      },
      body: blob,
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(`${blossomUploadErrorMessage(response.status, response.headers.get('X-Reason'))} (${server})`)
    }
    const payload = await response.json().catch(() => null)
    return parseBlossomUploadResponse(payload)
  } catch (error) {
    throw networkUploadError(server, error)
  } finally {
    clearTimeout(timer)
  }
}

export async function uploadBlobToBlossom(options: {
  blob: Blob
  session: Session
  servers?: string[]
  onStatus?: (message: string) => void
  timeoutMs?: number
}): Promise<BlossomUploadResult> {
  const buffer = await options.blob.arrayBuffer()
  const sha256 = await sha256Hex(buffer)
  const unsigned = unsignedBlossomUploadAuth(sha256)
  const signed = await signEventWithSession(options.session, unsigned, options.onStatus)
  const authorization = encodeBlossomAuthHeader(signed)
  const servers = options.servers?.length ? options.servers : blossomUploadServers()
  const timeoutMs = options.timeoutMs ?? BLOSSOM_UPLOAD_TIMEOUT_MS
  const failures: string[] = []

  for (const server of servers) {
    try {
      const descriptor = await putBlob(server, options.blob, authorization, timeoutMs)
      return { url: descriptor.url, sha256: descriptor.sha256 || sha256, server, descriptor }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : `Could not upload that photo to ${server}.`)
    }
  }

  const tried = servers.join(', ')
  const last = failures[failures.length - 1] ?? 'Could not upload that photo.'
  throw new Error(`${last} Tried: ${tried}.`)
}
