import { createServer } from 'vite'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

class MemoryStorage {
  #map = new Map()
  #limit
  constructor(limit = Number.POSITIVE_INFINITY) {
    this.#limit = limit
  }
  get length() {
    return this.#map.size
  }
  key(index) {
    return [...this.#map.keys()][index] ?? null
  }
  getItem(key) {
    return this.#map.has(key) ? this.#map.get(key) : null
  }
  setItem(key, value) {
    const next = new Map(this.#map)
    next.set(String(key), String(value))
    let size = 0
    for (const [entryKey, entryValue] of next) size += entryKey.length + entryValue.length
    if (size > this.#limit) {
      const error = new Error('The quota has been exceeded.')
      error.name = 'QuotaExceededError'
      throw error
    }
    this.#map = next
  }
  removeItem(key) {
    this.#map.delete(key)
  }
  clear() {
    this.#map.clear()
  }
}

function installStorage(limit) {
  const storage = new MemoryStorage(limit)
  globalThis.localStorage = storage
  return storage
}

function snapshotReload(storage) {
  const copy = new MemoryStorage()
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key) copy.setItem(key, storage.getItem(key))
  }
  globalThis.localStorage = copy
  return copy
}

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
})

try {
  installStorage()
  const storage = await server.ssrLoadModule('/src/lib/storage.ts')
  const drafts = await server.ssrLoadModule('/src/lib/sellDraft.ts')
  const listingsStore = await server.ssrLoadModule('/src/lib/listingsStore.ts')
  const auth = await server.ssrLoadModule('/src/nostr/auth.ts')
  const listing = await server.ssrLoadModule('/src/protocol/listing.ts')
  const samples = await server.ssrLoadModule('/src/sandbox/samples.ts')

  const session = {
    method: 'nip46',
    pubkey: 'aa'.repeat(32),
    npub: 'npub1test',
    lud16: 'jesse@strike.me',
    arkSecretHex: 'bb'.repeat(32),
    arkPubkey: 'cc'.repeat(32),
    bunkerUri: 'bunker://dd?relay=wss://relay.primal.net',
    nip46ClientSecretHex: 'ee'.repeat(32),
  }
  const trades = [{ id: 'trade_1', demo: true, userRole: 'buyer', trade: { tradeId: 'trade_1', stage: 'boarding' }, actors: {} }]
  const sample = samples.sampleListings()[0]
  const localListing = { ...sample, id: 'local:camera', sample: false, title: 'Reload camera' }

  assert(storage.saveJson('session', session), 'session should save')
  assert(storage.saveJson('lud16', session.lud16), 'lud16 should save')
  assert(storage.saveJson('trades', trades), 'trades should save')
  assert(listingsStore.saveLocalListings([localListing]), 'local listings should save')
  assert(
    drafts.saveSellDraft({
      step: 2,
      title: 'Film camera',
      priceSats: 42000,
      description: 'Works well',
      location: 'Austin',
      image: 'https://blossom.primal.net/camera.jpg',
      images: ['https://blossom.primal.net/camera.jpg', 'https://cdn.satellite.earth/side.jpg'],
      lud16: 'jesse@strike.me',
    }),
    'sell draft should save',
  )

  snapshotReload(globalThis.localStorage)

  const restoredSession = storage.loadJson('session', null)
  assert(restoredSession?.lud16 === 'jesse@strike.me', 'saved Lightning Address must survive reload')
  assert(restoredSession?.nip46ClientSecretHex === 'ee'.repeat(32), 'NIP-46 client secret must survive reload')
  assert(restoredSession?.bunkerUri?.startsWith('bunker://'), 'signer session must survive reload')
  assert(storage.loadJson('lud16', '') === 'jesse@strike.me', 'standalone lud16 must survive reload')
  assert(storage.loadJson('trades', [])[0]?.id === 'trade_1', 'active trades must survive reload')
  assert(listingsStore.loadLocalListings()[0]?.title === 'Reload camera', 'published local listings must survive reload')

  const restoredDraft = drafts.loadSellDraft()
  assert(restoredDraft?.title === 'Film camera', 'sell draft title must survive reload')
  assert(restoredDraft?.priceSats === 42000, 'sell draft price must survive reload')
  assert(restoredDraft?.description === 'Works well', 'sell draft description must survive reload')
  assert(restoredDraft?.location === 'Austin', 'sell draft location must survive reload')
  assert(restoredDraft?.image === 'https://blossom.primal.net/camera.jpg', 'sell draft photo must survive reload')
  assert(restoredDraft?.images?.[1] === 'https://cdn.satellite.earth/side.jpg', 'sell draft extra photos must survive reload')
  assert(restoredDraft?.step === 2, 'sell draft step must survive reload')
  assert(restoredDraft?.lud16 === 'jesse@strike.me', 'sell draft Lightning Address must survive reload')
  assert(drafts.isSellDraftPresent(restoredDraft), 'restored draft should count as present')
  assert(
    !drafts.isSellDraftPresent({ ...drafts.EMPTY_SELL_DRAFT, lud16: 'jesse@strike.me' }),
    'a saved Lightning Address alone must not keep a Sell draft alive',
  )

  drafts.clearSellDraft()
  assert(drafts.loadSellDraft() === null, 'publishing or Clear draft must remove the saved draft')

  const firstSecret = auth.getOrCreateNip46ClientSecretHex()
  const secondSecret = auth.getOrCreateNip46ClientSecretHex()
  assert(firstSecret === secondSecret, 'NIP-46 client secret must stay stable across connects')
  snapshotReload(globalThis.localStorage)
  assert(auth.getOrCreateNip46ClientSecretHex() === firstSecret, 'NIP-46 client secret must survive reload')

  const connectUri = auth.createSignerConnectUri(firstSecret)
  assert(connectUri.startsWith('nostrconnect://'), 'pairing URI must use nostrconnect://')
  assert(connectUri.includes('name=BFire'), 'pairing URI must advertise BFire')
  assert(connectUri.includes('url=https%3A%2F%2Fbfire.org') || connectUri.includes('url=https://bfire.org'), 'pairing URI must include the BFire URL')
  const stripped = auth.bunkerUriWithoutSecret('bunker://abc?relay=wss://relay.primal.net&secret=once')
  assert(!stripped.includes('secret='), 'reconnect must drop a consumed one-time secret')
  assert(stripped.includes('relay='), 'reconnect must keep the bunker relay')
  assert(auth.androidSignerIntent(connectUri).startsWith('intent://'), 'Android launch must use a NIP-55-style intent')

  const local = await auth.createLocalSession('seller@strike.me')
  assert(local.method === 'local' && local.secretHex, 'local accounts must keep a recovery key on this device')
  assert(storage.saveJson('session', { ...local, vaultUnlocked: true, tradeSecretHex: '11'.repeat(32), tradePubkey: '22'.repeat(32) }), 'local session should save')
  snapshotReload(globalThis.localStorage)
  const restoredLocal = storage.loadJson('session', null)
  assert(restoredLocal?.method === 'local', 'local account session must survive reload')
  assert(restoredLocal?.secretHex === local.secretHex, 'local recovery key must survive reload')
  assert(restoredLocal?.vaultUnlocked === true, 'unlocked local vault must survive reload')

  const ephemeral = await auth.createEphemeralSession('seller@strike.me')
  const unsigned = listing.unsignedListingEvent({
    title: 'Signed locally',
    summary: 'Signed locally',
    description: 'Signed locally',
    priceSats: 12000,
    geohash: '9q8yy',
    location: 'San Francisco',
    bondRatio: 1,
    timeoutSec: 3600,
    forfeit: 'opensats@npub.cash',
    expirationHours: 24,
    image: '/listings/camera.svg',
    category: 'goods',
  }, ephemeral.pubkey)
  const signed = await auth.signEventWithSession(ephemeral, unsigned)
  assert(signed.sig && signed.pubkey === ephemeral.pubkey, 'ephemeral sessions must sign locally')
  assert(listing.listingFromEvent(signed, false)?.title === 'Signed locally', 'signed listing events must parse')
  assert(!unsigned.tags.some((tag) => tag[0] === '-'), 'public listings must not carry a NIP-70 protected tag')
  assert(!signed.tags.some((tag) => tag[0] === '-'), 'signed public listings must not carry a NIP-70 protected tag')

  installStorage(900)
  assert(storage.saveJson('session', session), 'protected session must save in a tight store')
  assert(storage.saveJson('lud16', 'jesse@strike.me'), 'protected lud16 must save in a tight store')
  assert(storage.saveJson('trades', trades), 'protected trades must save in a tight store')
  const huge = { blob: 'x'.repeat(4000) }
  assert(!storage.saveJson('sellDraft', huge), 'an oversized draft must fail without throwing')
  assert(storage.loadJson('session', null)?.lud16 === 'jesse@strike.me', 'quota errors must not wipe the session')
  assert(storage.loadJson('lud16', '') === 'jesse@strike.me', 'quota errors must not wipe the Lightning Address')
  assert(storage.loadJson('trades', [])[0]?.id === 'trade_1', 'quota errors must not wipe trades')

  console.log('persist ok')
} finally {
  await server.close()
}
