import { BunkerSigner, createNostrConnectURI, parseBunkerInput, toBunkerURL, type BunkerPointer } from 'nostr-tools/nip46'
import { SimplePool } from 'nostr-tools/pool'
import { finalizeEvent, type Event as NostrEvent, type EventTemplate } from 'nostr-tools/pure'
import { hexToBytes } from '../lib/bytes'
import { loadJson, saveJson, STORAGE_KEYS } from '../lib/storage'
import { APP_NAME, DEFAULT_RELAYS } from '../protocol/constants'
import { activeRelays, uniqueRelays, withoutRetiredRelays } from './relayList'
import type { Session } from '../types'
import { npubFromPubkey, pubkeyFromSecret, randomSecretHex, secretHexFromNsec } from './keys'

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
export const NIP46_RECONNECT_MESSAGE =
  'Your signer app no longer recognizes this BFire connection. Open Advanced settings, connect the signer again, then try again.'
export const NIP46_FRESH_LINK_MESSAGE =
  'That signer link was rejected. Copy a fresh bunker:// link from Primal or Amber and try again.'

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
  const pointerRelays = uniqueRelays(pointer?.relays ?? [])
  const appRelays = withoutRetiredRelays([...customRelays, ...activeRelays(customRelays), ...DEFAULT_RELAYS])
  return uniqueRelays([...pointerRelays, ...appRelays])
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '')
}

function isAlreadyConnectedError(error: unknown): boolean {
  return /already connected|already authorized|already paired/i.test(errorMessage(error))
}

function isConsumedSecretError(error: unknown): boolean {
  return /invalid secret|secret (?:already )?(?:used|consumed|expired|invalid)|unauthorized|not authorized|unknown client/i.test(
    errorMessage(error),
  )
}

function isLostPairingError(error: unknown): boolean {
  return /invalid secret|unauthorized|not authorized|unknown client|no permission|forbidden|auth(?:entication)? required/i.test(
    errorMessage(error),
  )
}

/** The remote signer picks this URL. Only follow https so it cannot run script in the app's origin. */
export function openSignerAuthUrl(url: string): void {
  if (typeof window === 'undefined') return
  try {
    if (new URL(url).protocol === 'https:') window.open(url, '_blank', 'noopener,noreferrer')
  } catch {
    // Ignore a malformed approval link.
  }
}

function nip46SignerParams(pool: SimplePool) {
  return {
    pool,
    timeout: NIP46_SIGN_TIMEOUT_MS,
    onauth: openSignerAuthUrl,
  }
}

function rememberBunker(clientSecretHex: string, pointer: BunkerPointer, bunker: BunkerSigner, pool: SimplePool): void {
  cachedBunker = {
    clientSecretHex,
    bunkerUri: toBunkerURL({ pubkey: pointer.pubkey, relays: pointer.relays, secret: null }),
    bunker,
    pool,
  }
}

function openBunker(
  clientSecretHex: string,
  pointer: BunkerPointer,
  secret: string | null,
  pool: SimplePool,
): BunkerSigner {
  return BunkerSigner.fromBunker(hexToBytes(clientSecretHex), { ...pointer, secret }, nip46SignerParams(pool))
}

async function closeBunkerQuietly(bunker: BunkerSigner | null): Promise<void> {
  if (!bunker) return
  try {
    await bunker.close()
  } catch {
    // A failed handshake should not block cleanup.
  }
}

function closePoolQuietly(pool: SimplePool, relays: string[]): void {
  try {
    pool.close(relays)
  } catch {
    // Pool shutdown is best-effort.
  }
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

async function restorePairedBunker(clientSecretHex: string, pointer: BunkerPointer): Promise<BunkerSigner> {
  const pool = new SimplePool()
  // The client key is already paired. nostr-tools can sign immediately; a second
  // connect() RPC with an empty secret is what many signers reject as "invalid secret".
  const bunker = openBunker(clientSecretHex, pointer, null, pool)
  rememberBunker(clientSecretHex, pointer, bunker, pool)
  return bunker
}

async function connectBunker(clientSecretHex: string, pointer: BunkerPointer): Promise<BunkerSigner> {
  const pool = new SimplePool()
  let bunker = openBunker(clientSecretHex, pointer, pointer.secret, pool)
  try {
    try {
      await bunker.connect(NIP46_CLIENT_METADATA)
    } catch (error) {
      if (!isAlreadyConnectedError(error)) throw error
    }
    rememberBunker(clientSecretHex, pointer, bunker, pool)
    return bunker
  } catch (error) {
    await closeBunkerQuietly(bunker)
    if (isConsumedSecretError(error)) {
      bunker = openBunker(clientSecretHex, pointer, null, pool)
      try {
        await bunker.getPublicKey()
        rememberBunker(clientSecretHex, pointer, bunker, pool)
        return bunker
      } catch {
        await closeBunkerQuietly(bunker)
        closePoolQuietly(pool, pointer.relays)
        throw new Error(pointer.secret ? NIP46_FRESH_LINK_MESSAGE : NIP46_RECONNECT_MESSAGE)
      }
    }
    closePoolQuietly(pool, pointer.relays)
    throw error
  }
}

async function liveBunkerForSession(session: Session): Promise<BunkerSigner> {
  if (!session.bunkerUri) throw new Error('Reconnect your signer app in Advanced settings, then try again.')
  const clientSecretHex = getOrCreateNip46ClientSecretHex(session.nip46ClientSecretHex)
  const pointer = await parseBunkerInput(session.bunkerUri)
  if (!pointer) throw new Error('That signer connection is no longer valid. Connect the signer app again.')
  if (
    cachedBunker &&
    cachedBunker.clientSecretHex === clientSecretHex &&
    cachedBunker.bunker.bp.pubkey === pointer.pubkey
  ) {
    return cachedBunker.bunker
  }

  await closeCachedBunker()
  pointer.relays = relaysFor(pointer)
  return restorePairedBunker(clientSecretHex, pointer)
}

export async function resetNip46BunkerCache(): Promise<void> {
  await closeCachedBunker()
}

function arkFields(existingArk?: string) {
  const arkSecretHex = existingArk ?? randomSecretHex()
  return {
    arkSecretHex,
    arkPubkey: pubkeyFromSecret(arkSecretHex),
  }
}

/** Restore must not mint a wallet seed. The vault supplies it after relays return the identity. */
function restoredArkFields(existingArk?: string) {
  if (existingArk && /^[0-9a-f]{64}$/i.test(existingArk)) {
    return {
      arkSecretHex: existingArk.toLowerCase(),
      arkPubkey: pubkeyFromSecret(existingArk),
    }
  }
  return { arkSecretHex: '', arkPubkey: '' }
}

export function sessionUsesLocalKey(session: Session): boolean {
  return Boolean(session.secretHex) && (session.method === 'ephemeral' || session.method === 'local')
}

function localKeySession(method: 'ephemeral' | 'local', secretHex: string, lud16: string, existingArk?: string): Session {
  const pubkey = pubkeyFromSecret(secretHex)
  return {
    method,
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex,
    lud16,
    ...arkFields(existingArk),
  }
}

export async function createEphemeralSession(lud16: string): Promise<Session> {
  return localKeySession('ephemeral', randomSecretHex(), lud16)
}

export async function createLocalSession(lud16: string): Promise<Session> {
  return localKeySession('local', randomSecretHex(), lud16)
}

export async function restoreLocalSession(nsec: string, lud16: string, existingArk?: string): Promise<Session> {
  const secretHex = secretHexFromNsec(nsec)
  const pubkey = pubkeyFromSecret(secretHex)
  return {
    method: 'local',
    pubkey,
    npub: npubFromPubkey(pubkey),
    secretHex,
    lud16,
    ...restoredArkFields(existingArk),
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
  const bunker = await connectBunker(nip46ClientSecretHex, pointer)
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
    perms: [
      'get_public_key',
      'sign_event:30078',
      'sign_event:30402',
      'sign_event:30403',
      'sign_event:30404',
      'nip44_encrypt',
      'nip44_decrypt',
    ],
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
    onauth: openSignerAuthUrl,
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

export const NIP44_UNAVAILABLE_MESSAGE =
  'This signer cannot decrypt private trade messages. Use a local key, or a NIP-07 / NIP-46 signer that supports NIP-44, to receive trades from the other person.'

export const NIP46_DECRYPT_TIMEOUT_MESSAGE =
  'Your signer app did not approve decryption in time. Open Primal or Amber and try again.'

const nip46DecryptTail = new Map<string, Promise<void>>()

function nip46DecryptQueueKey(session: Session): string {
  return `${session.pubkey}:${session.bunkerUri ?? ''}`
}

async function enqueueNip46Decrypt<T>(session: Session, work: () => Promise<T>): Promise<T> {
  const key = nip46DecryptQueueKey(session)
  const previous = nip46DecryptTail.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  nip46DecryptTail.set(
    key,
    previous.then(
      () => gate,
      () => gate,
    ),
  )
  await previous.catch(() => undefined)
  try {
    return await work()
  } finally {
    release()
  }
}

export function isNip46DecryptTimeout(error: unknown): boolean {
  const message = errorMessage(error)
  return (
    message === NIP46_DECRYPT_TIMEOUT_MESSAGE ||
    /did not approve decryption in time|decrypt(?:ion)? timed out|nip46.*timeout|timeout.*nip46/i.test(message)
  )
}

export function isNip44MethodUnavailable(error: unknown): boolean {
  if (error instanceof Nip44UnavailableError) return true
  if (isNip46DecryptTimeout(error)) return false
  const message = errorMessage(error)
  if (!/nip44(?:_decrypt|_encrypt)?/i.test(message)) return false
  return /not (?:supported|implemented)|unimplemented|unsupported|unknown method|forbidden|permission denied|no permission|not allowed/i.test(
    message,
  )
}

export function isRetryableNip44DecryptError(error: unknown): boolean {
  if (error instanceof Nip44UnavailableError) return false
  if (isNip46DecryptTimeout(error)) return true
  const message = errorMessage(error)
  if (message === NIP46_RECONNECT_MESSAGE) return true
  return /reconnect your signer|no longer recognizes this BFire connection|unavailable|disconnected|not connected|connection (?:lost|failed|closed)|websocket|signer app/i.test(
    message,
  )
}

export class Nip44UnavailableError extends Error {
  constructor(message = NIP44_UNAVAILABLE_MESSAGE) {
    super(message)
    this.name = 'Nip44UnavailableError'
  }
}

export function sessionCanNip44Decrypt(session: Session): boolean {
  if (sessionUsesLocalKey(session)) return Boolean(session.secretHex)
  if (session.method === 'nip07') return Boolean(typeof window !== 'undefined' && window.nostr?.nip44?.decrypt)
  if (session.method === 'nip46') return Boolean(session.bunkerUri)
  return false
}

export async function nip44EncryptWithSession(
  session: Session,
  recipientPubkey: string,
  plaintext: string,
): Promise<string> {
  if (sessionUsesLocalKey(session)) {
    if (!session.secretHex) throw new Nip44UnavailableError()
    const { encrypt, getConversationKey } = await import('nostr-tools/nip44')
    return encrypt(plaintext, getConversationKey(hexToBytes(session.secretHex), recipientPubkey))
  }
  if (session.method === 'nip07') {
    if (!window.nostr?.nip44?.encrypt) throw new Nip44UnavailableError()
    return window.nostr.nip44.encrypt(recipientPubkey, plaintext)
  }
  if (session.method === 'nip46') {
    try {
      const bunker = await liveBunkerForSession(session)
      return await withTimeout(
        bunker.nip44Encrypt(recipientPubkey, plaintext),
        NIP46_SIGN_TIMEOUT_MS,
        'Your signer app did not approve encryption in time. Open Primal or Amber and try again.',
      )
    } catch (error) {
      if (error instanceof Nip44UnavailableError) throw error
      if (isLostPairingError(error)) throw new Error(NIP46_RECONNECT_MESSAGE)
      throw error
    }
  }
  throw new Nip44UnavailableError()
}

export async function nip44DecryptWithSession(
  session: Session,
  senderPubkey: string,
  ciphertext: string,
): Promise<string> {
  if (sessionUsesLocalKey(session)) {
    if (!session.secretHex) throw new Nip44UnavailableError()
    const { decrypt, getConversationKey } = await import('nostr-tools/nip44')
    return decrypt(ciphertext, getConversationKey(hexToBytes(session.secretHex), senderPubkey))
  }
  if (session.method === 'nip07') {
    if (!window.nostr?.nip44?.decrypt) throw new Nip44UnavailableError()
    return window.nostr.nip44.decrypt(senderPubkey, ciphertext)
  }
  if (session.method === 'nip46') {
    return enqueueNip46Decrypt(session, async () => {
      try {
        const bunker = await liveBunkerForSession(session)
        return await withTimeout(
          bunker.nip44Decrypt(senderPubkey, ciphertext),
          NIP46_SIGN_TIMEOUT_MS,
          NIP46_DECRYPT_TIMEOUT_MESSAGE,
        )
      } catch (error) {
        if (error instanceof Nip44UnavailableError) throw error
        if (isNip46DecryptTimeout(error)) {
          throw error instanceof Error ? error : new Error(NIP46_DECRYPT_TIMEOUT_MESSAGE)
        }
        if (isLostPairingError(error)) throw new Error(NIP46_RECONNECT_MESSAGE)
        if (isNip44MethodUnavailable(error)) throw new Nip44UnavailableError()
        throw error
      }
    })
  }
  throw new Nip44UnavailableError()
}

export async function readSignerPubkey(session: Session): Promise<string> {
  if (sessionUsesLocalKey(session)) return session.pubkey
  if (session.method === 'nip07') {
    if (!window.nostr) throw new Error('Open BFire in a browser that can reach your signer, then try again.')
    return window.nostr.getPublicKey()
  }
  if (session.method === 'nip46') {
    const bunker = await liveBunkerForSession(session)
    return bunker.getPublicKey()
  }
  return session.pubkey
}

export function signerDisplayName(session: Session | null | undefined): string {
  if (!session) return 'your signer'
  if (session.method === 'nip46') return 'Primal or Amber'
  if (session.method === 'nip07') return 'your browser signer'
  return 'this device'
}

export function isSignerDeniedError(error: unknown): boolean {
  const message = errorMessage(error)
  return /denied|rejected|declined|cancell?ed|user abort|not approved/i.test(message)
}

export function isSignerTimeoutError(error: unknown): boolean {
  const message = errorMessage(error)
  return /timed out|timeout|did not approve|didn't answer/i.test(message)
}

export async function signEventWithSession(
  session: Session,
  unsignedEvent: EventTemplate,
  onStatus?: (message: string) => void,
): Promise<NostrEvent> {
  if (sessionUsesLocalKey(session)) {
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
    try {
      const bunker = await liveBunkerForSession(session)
      return await withTimeout(
        bunker.signEvent(unsignedEvent),
        NIP46_SIGN_TIMEOUT_MS,
        'Your signer app did not approve in time. Open Primal or Amber and try again.',
      )
    } catch (error) {
      if (isLostPairingError(error)) throw new Error(NIP46_RECONNECT_MESSAGE)
      throw error
    }
  }

  throw new Error('Could not publish from this browser. Open Advanced settings if you use an external signer.')
}
