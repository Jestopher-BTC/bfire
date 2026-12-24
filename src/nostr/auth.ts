import { BunkerSigner, createNostrConnectURI, parseBunkerInput, toBunkerURL, type BunkerPointer } from 'nostr-tools/nip46'
import { SimplePool } from 'nostr-tools/pool'
import { finalizeEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import { APP_NAME, DEFAULT_RELAYS } from '../protocol/constants'
import type { Session } from '../types'
import { npubFromPubkey, pubkeyFromSecret, randomSecretHex } from './keys'

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>
      signEvent(event: EventTemplate): Promise<unknown>
      nip44?: {
        encrypt(pubkey: string, plaintext: string): Promise<string>
        decrypt(pubkey: string, ciphertext: string): Promise<string>
      }
    }
  }
}

export const BFIRE_APP_URL = 'https://bfire.org'
export const NIP46_CLIENT_METADATA = { name: APP_NAME, url: BFIRE_APP_URL }
export const NIP46_SIGN_TIMEOUT_MS = 90_000
export const SIGNER_WAIT_MESSAGE = 'Waiting for your signer app to approve…'

const HEX_SECRET = /^[0-9a-f]{64}$/i

interface CachedBunker {
  clientSecretHex: string
  bunkerUri: string
  bunker: BunkerSigner
  pool: SimplePool
}

let cachedBunker: CachedBunker | null = null

function isHexSecret(value: string | undefined | null): value is string {
  return Boolean(value && HEX_SECRET.test(value))
}

export function getOrCreateNip46ClientSecretHex(existing?: string): string {
  if (isHexSecret(existing)) return existing.toLowerCase()
  const stored = loadJson<string>(STORAGE_KEYS.nip46ClientSecret, '')
  if (isHexSecret(stored)) return stored.toLowerCase()
  const next = randomSecretHex()
  saveJson(STORAGE_KEYS.nip46ClientSecret, next)
  return next
}

export function bunkerUriWithoutSecret(uri: string): string {
  try {
    const url = new URL(uri)
    url.searchParams.delete('secret')
    const query = url.searchParams.toString()
    return `${url.protocol}//${url.host}${url.pathname}${query ? `?${query}` : ''}`
  } catch {
    return uri.replace(/([?&])secret=[^&]*/i, '$1').replace(/[?&]$/, '').replace('?&', '?')
  }
}

function pairingSecret(): string {
  return randomSecretHex().slice(0, 24)
}

function relaysFor(pointer?: BunkerPointer | null, customRelays: string[] = []): string[] {
  const relays = [...(pointer?.relays ?? []), ...customRelays, ...DEFAULT_RELAYS]
    .map((item) => item.trim())
    .filter(Boolean)
  return [...new Set(relays)]
}

function isAlreadyConnectedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /already connected|already authorized|already paired/i.test(message)
}

function isConsumedSecretError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /secret|unauthorized|not authorized|invalid|expired|unknown client/i.test(message)
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function closeCachedBunker(): Promise<void> {
  if (!cachedBunker) return
  try {
    await cachedBunker.bunker.close()
  } catch {
    // Closing a stale signer should not block a new connection.
  }
  try {
    cachedBunker.pool.close(cachedBunker.bunker.bp.relays)
  } catch {
    // Pool shutdown is best-effort.
  }
  cachedBunker = null
}

async function connectBunker(
  clientSecretHex: string,
  pointer: BunkerPointer,
  options: { reconnect?: boolean } = {},
): Promise<BunkerSigner> {
  const pool = new SimplePool()
  const clientSecret = hexToBytes(clientSecretHex)
  const params = {
    pool,
    timeout: NIP46_SIGN_TIMEOUT_MS,
    onauth: (url: string) => {
      if (typeof window !== 'undefined' && url) window.open(url, '_blank', 'noopener,noreferrer')
    },
  }

  const attempt = async (secret: string | null) => {
    const bunker = BunkerSigner.fromBunker(clientSecret, { ...pointer, secret }, params)
    try {
      await bunker.connect(NIP46_CLIENT_METADATA)
    } catch (error) {
      if (!isAlreadyConnectedError(error)) throw error
    }
    return bunker
  }

  try {
    const bunker = await attempt(options.reconnect ? null : pointer.secret)
    cachedBunker = {
      clientSecretHex,
      bunkerUri: toBunkerURL({ pubkey: pointer.pubkey, relays: pointer.relays, secret: null }),
      bunker,
      pool,
    }
    return bunker
  } catch (error) {
    if (pointer.secret && (options.reconnect || isConsumedSecretError(error) || isAlreadyConnectedError(error))) {
      const bunker = await attempt(null)
      cachedBunker = {
        clientSecretHex,
        bunkerUri: toBunkerURL({ pubkey: pointer.pubkey, relays: pointer.relays, secret: null }),
        bunker,
        pool,
      }
      return bunker
    }
    try {
      pool.close(pointer.relays)
    } catch {
      // Ignore pool cleanup after a failed connect.
    }
    throw error
  }
}

async function liveBunkerForSession(session: Session): Promise<BunkerSigner> {
  if (!session.bunkerUri) throw new Error('Reconnect your signer app in Advanced settings, then try again.')
  const clientSecretHex = getOrCreateNip46ClientSecretHex(session.nip46ClientSecretHex)
  if (
    cachedBunker &&
    cachedBunker.clientSecretHex === clientSecretHex &&
    cachedBunker.bunkerUri === bunkerUriWithoutSecret(session.bunkerUri)
  ) {
    return cachedBunker.bunker
  }

  await closeCachedBunker()
  const pointer = await parseBunkerInput(session.bunkerUri)
  if (!pointer) throw new Error('That signer connection is no longer valid. Connect the signer app again.')
  pointer.relays = relaysFor(pointer)
  return connectBunker(clientSecretHex, pointer, { reconnect: true })
}

function arkFields(existingArk?: string) {
  const arkSecretHex = existingArk ?? randomSecretHex()
  return {
    arkSecretHex,
    arkPubkey: pubkeyFromSecret(arkSecretHex),
  }
}

export async function createEphemeralSession(lud16: string): Promise<Session> {
  const secretHex = randomSecretHex()
  const pubkey = pubkeyFromSecret(secretHex)
  return {
    method: 'ephemeral',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex,
    lud16,
    ...arkFields(),
  }
}

export async function connectNip07(lud16: string, existingArk?: string): Promise<Session> {
  if (!window.nostr) throw new Error('No browser signer found on this device.')
  const pubkey = await window.nostr.getPublicKey()
  return {
    method: 'nip07',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16,
    ...arkFields(existingArk),
  }
}

export async function connectNip46(
  bunkerUri: string,
  lud16: string,
  existing?: Pick<Session, 'arkSecretHex' | 'nip46ClientSecretHex'> | null,
): Promise<Session> {
  const pointer = await parseBunkerInput(bunkerUri)
  if (!pointer) throw new Error('Paste a signer link that starts with bunker://')
  pointer.relays = relaysFor(pointer)
  const nip46ClientSecretHex = getOrCreateNip46ClientSecretHex(existing?.nip46ClientSecretHex)
  await closeCachedBunker()
  const bunker = await connectBunker(nip46ClientSecretHex, pointer, { reconnect: Boolean(existing?.nip46ClientSecretHex) })
  const pubkey = await bunker.getPublicKey()
  return {
    method: 'nip46',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16,
    ...arkFields(existing?.arkSecretHex),
    bunkerUri: bunkerUriWithoutSecret(bunkerUri.startsWith('bunker://') ? bunkerUri : toBunkerURL(pointer)),
    nip46ClientSecretHex,
  }
}

export function createSignerConnectUri(clientSecretHex = getOrCreateNip46ClientSecretHex(), relays: string[] = DEFAULT_RELAYS): string {
  return createNostrConnectURI({
    clientPubkey: pubkeyFromSecret(clientSecretHex),
    relays: relaysFor(null, relays),
    secret: pairingSecret(),
    name: APP_NAME,
    url: BFIRE_APP_URL,
    perms: ['sign_event', 'get_public_key', 'nip44_encrypt', 'nip44_decrypt'],
  })
}

export function androidSignerIntent(uri: string): string {
  const withoutScheme = uri.replace(/^nostrconnect:\/\//i, '')
  return `intent://${withoutScheme}#Intent;scheme=nostrconnect;action=android.intent.action.VIEW;category=android.intent.category.BROWSABLE;end`
}

export function launchSignerApp(uri: string): void {
  if (typeof window === 'undefined') return
  const mobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  if (!mobile) return
  const android = /Android/i.test(navigator.userAgent)
  window.location.href = android ? androidSignerIntent(uri) : uri
}

export async function waitForNostrConnect(
  uri: string,
  lud16: string,
  existing?: Pick<Session, 'arkSecretHex' | 'nip46ClientSecretHex'> | null,
  maxWaitMs = 180_000,
): Promise<Session> {
  const nip46ClientSecretHex = getOrCreateNip46ClientSecretHex(existing?.nip46ClientSecretHex)
  await closeCachedBunker()
  const pool = new SimplePool()
  const bunker = await BunkerSigner.fromURI(hexToBytes(nip46ClientSecretHex), uri, {
    pool,
    timeout: NIP46_SIGN_TIMEOUT_MS,
    onauth: (url: string) => {
      if (typeof window !== 'undefined' && url) window.open(url, '_blank', 'noopener,noreferrer')
    },
  }, maxWaitMs)
  const pubkey = await bunker.getPublicKey()
  const bunkerUri = toBunkerURL({
    pubkey: bunker.bp.pubkey,
    relays: bunker.bp.relays.length ? bunker.bp.relays : DEFAULT_RELAYS,
    secret: null,
  })
  cachedBunker = { clientSecretHex: nip46ClientSecretHex, bunkerUri, bunker, pool }
  return {
    method: 'nip46',
    pubkey,
    npub: npubFromPubkey(pubkey),
    lud16,
    ...arkFields(existing?.arkSecretHex),
    bunkerUri,
    nip46ClientSecretHex,
  }
}

export async function signEventWithSession(
  session: Session,
  unsignedEvent: EventTemplate,
  onStatus?: (message: string) => void,
): Promise<NostrEvent> {
  if (session.method === 'ephemeral') {
    if (!session.secretHex) throw new Error('This phone is missing its local signing key. Refresh and try again.')
    return finalizeEvent(unsignedEvent, hexToBytes(session.secretHex))
  }

  if (session.method === 'nip07') {
    if (!window.nostr) throw new Error('Open BFire in a browser that can reach your signer, then try again.')
    onStatus?.(SIGNER_WAIT_MESSAGE)
    return (await window.nostr.signEvent({
      kind: unsignedEvent.kind,
      created_at: unsignedEvent.created_at,
      tags: unsignedEvent.tags,
      content: unsignedEvent.content,
    })) as NostrEvent
  }

  if (session.method === 'nip46') {
    onStatus?.(SIGNER_WAIT_MESSAGE)
    const bunker = await liveBunkerForSession(session)
    return withTimeout(
      bunker.signEvent(unsignedEvent),
      NIP46_SIGN_TIMEOUT_MS,
      'Your signer app did not approve in time. Open Primal or Amber and try again.',
    )
  }

  throw new Error('Could not publish from this browser. Open Advanced settings if you use an external signer.')
}
