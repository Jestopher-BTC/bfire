import 'fake-indexeddb/auto'
import { beforeAll, expect, it, vi } from 'vitest'
import type { TradeRecord } from '../../src/state/v03/record'
import { BrowserStore } from '../../src/state/v03/store'
import { Table } from './desks'
import { makeWorld, type World } from './world'

vi.setConfig({ testTimeout: 60_000 })
let w: World
beforeAll(async () => {
  w = await makeWorld()
  if (!navigator.locks) Object.defineProperty(navigator, 'locks', { value: { request: (_: string, task: () => unknown) => task() }, configurable: true })
})

/** The first version that was on bfire.org. Keep this copy: it must not follow the code. */
function openVersion1(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    request.onupgradeneeded = () => ['trades', 'listings', 'flags'].forEach((table) => request.result.createObjectStore(table))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

it('an update from version 1 keeps each trade, listing and backup mark, also with an old tab open', async () => {
  const t = new Table(w)
  const id = await t.lock()
  const record = (await t.seller.store.trade(id)) as TradeRecord
  const [listing] = await t.seller.store.listings()
  const old = await openVersion1('bfire-v03-user')
  let asked = false
  old.onversionchange = () => { asked = true; old.close() }
  await new Promise<void>((resolve, reject) => {
    const change = old.transaction(['trades', 'listings', 'flags'], 'readwrite')
    change.objectStore('trades').put(record, id)
    change.objectStore('listings').put(listing, listing!.d)
    change.objectStore('flags').put(true, 'backup')
    change.oncomplete = () => resolve()
    change.onerror = () => reject(change.error)
  })

  const store = new BrowserStore('user')
  expect(await store.trades()).toEqual([record])
  expect(asked).toBe(true)
  expect(await store.trade(id)).toEqual(record)
  expect(await store.listings()).toEqual([listing])
  expect(await store.flag('backup')).toBe(true)
  expect(await store.feeSpends()).toEqual([])
  await store.saveFeeSpends([{ at: 1, sats: 2 }])
  await store.saveTrade({ ...record, fault: 'x' })
  const again = new BrowserStore('user')
  expect(await again.feeSpends()).toEqual([{ at: 1, sats: 2 }])
  expect((await again.trade(id))?.fault).toBe('x')
})
