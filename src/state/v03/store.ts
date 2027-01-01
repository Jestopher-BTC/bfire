import { rememberV03Trades } from '../../lib/v03ProtocolLogs'
import type { ListingRecord, TradeRecord } from './record'

/** One miner-fee payment of this device, for the day limit of all trades together. */
export interface FeeSpend {
  at: number
  sats: number
}

export interface TradeStore {
  trades(): Promise<TradeRecord[]>
  trade(id: string): Promise<TradeRecord | null>
  /** The record is on disk when this returns. A record is written as a whole or not at all. */
  saveTrade(record: TradeRecord): Promise<void>
  /** Only for an offer that the seller never answered. */
  deleteTrade(id: string): Promise<void>
  listings(): Promise<ListingRecord[]>
  saveListing(listing: ListingRecord): Promise<void>
  flag(name: string): Promise<boolean>
  setFlag(name: string, on: boolean): Promise<void>
  feeSpends(): Promise<FeeSpend[]>
  saveFeeSpends(spends: FeeSpend[]): Promise<void>
  /** Only one task for one name runs at a time, in all tabs together. */
  exclusive<T>(name: string, task: () => Promise<T>): Promise<T>
}

/** For tests. It keeps text, so nothing survives that a real store would lose. */
export class MemoryStore implements TradeStore {
  readonly text = new Map<string, string>()
  private readonly queues = new Map<string, Promise<unknown>>()
  private all = <T>(prefix: string) => [...this.text].filter(([key]) => key.startsWith(prefix)).map(([, value]) => JSON.parse(value) as T)

  trades = async () => this.all<TradeRecord>('trade:')
  trade = async (id: string) => JSON.parse(this.text.get(`trade:${id}`) ?? 'null') as TradeRecord | null
  saveTrade = async (record: TradeRecord) => void this.text.set(`trade:${record.id}`, JSON.stringify(record))
  deleteTrade = async (id: string) => void this.text.delete(`trade:${id}`)
  listings = async () => this.all<ListingRecord>('listing:')
  saveListing = async (listing: ListingRecord) => void this.text.set(`listing:${listing.d}`, JSON.stringify(listing))
  flag = async (name: string) => this.text.has(`flag:${name}`)
  setFlag = async (name: string, on: boolean) => void (on ? this.text.set(`flag:${name}`, '1') : this.text.delete(`flag:${name}`))
  feeSpends = async () => JSON.parse(this.text.get('fee-spends') ?? '[]') as FeeSpend[]
  saveFeeSpends = async (spends: FeeSpend[]) => void this.text.set('fee-spends', JSON.stringify(spends))
  exclusive<T>(name: string, task: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(name) ?? Promise.resolve()).then(task, task)
    this.queues.set(name, turn.catch(() => {}))
    return turn
  }
}

const done = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('The storage did not answer'))
  })

/** One database for each user, so that two accounts in one browser never see each other's trades. */
export class BrowserStore implements TradeStore {
  private readonly name: string
  private db: Promise<IDBDatabase> | null = null

  constructor(user: string) {
    if (!globalThis.navigator?.locks || !globalThis.indexedDB) throw new Error('This browser cannot keep trades safely. Use a newer browser.')
    this.name = `bfire-v03-${user}`
  }

  private open(): Promise<IDBDatabase> {
    this.db ??= (async () => {
      const request = indexedDB.open(this.name, 2)
      request.onupgradeneeded = () => ['trades', 'listings', 'flags', 'spends'].forEach((table) => {
        if (!request.result.objectStoreNames.contains(table)) request.result.createObjectStore(table)
      })
      const db = await done(request)
      // Another tab with a newer app must be able to update the database.
      db.onversionchange = () => { db.close(); this.db = null }
      db.onclose = () => { this.db = null }
      return db
    })()
    this.db.catch(() => { this.db = null })
    return this.db
  }

  private async read<T>(table: string, request: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return done(request((await this.open()).transaction(table).objectStore(table)))
  }

  /** `strict` waits for the disk. The write counts only when the transaction completes. */
  private async write(table: string, request: (store: IDBObjectStore) => IDBRequest): Promise<void> {
    const transaction = (await this.open()).transaction(table, 'readwrite', { durability: 'strict' })
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('The trade could not be saved'))
      request(transaction.objectStore(table))
    })
  }

  trades = async () => {
    const records = await this.read<TradeRecord[]>('trades', (store) => store.getAll())
    rememberV03Trades(records)
    return records
  }
  trade = async (id: string) => (await this.read<TradeRecord | undefined>('trades', (store) => store.get(id))) ?? null
  saveTrade = async (record: TradeRecord) => {
    await this.write('trades', (store) => store.put(record, record.id))
    rememberV03Trades(await this.trades())
  }
  deleteTrade = async (id: string) => {
    await this.write('trades', (store) => store.delete(id))
    rememberV03Trades(await this.trades())
  }
  listings = () => this.read<ListingRecord[]>('listings', (store) => store.getAll())
  saveListing = (listing: ListingRecord) => this.write('listings', (store) => store.put(listing, listing.d))
  flag = async (name: string) => Boolean(await this.read('flags', (store) => store.get(name)))
  setFlag = (name: string, on: boolean) => this.write('flags', (store) => (on ? store.put(true, name) : store.delete(name)))
  feeSpends = async () => (await this.read<FeeSpend[] | undefined>('spends', (store) => store.get('day'))) ?? []
  saveFeeSpends = (spends: FeeSpend[]) => this.write('spends', (store) => store.put(spends, 'day'))
  exclusive = <T>(name: string, task: () => Promise<T>) => navigator.locks.request(`${this.name}:${name}`, task) as Promise<T>
}
