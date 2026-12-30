import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { Spend, Store, Watched } from './watcher'

/** Write to a new file, then put it in place. After a power loss, the file is the old one or the new one. */
export function writeSafely(path: string, text: string) {
  const file = openSync(`${path}.new`, 'w', 0o600)
  try {
    writeSync(file, text)
    fsyncSync(file)
  } finally {
    closeSync(file)
  }
  renameSync(`${path}.new`, path)
}

const TRADE = /^([0-9a-f]{64}-\d{1,5})\.json$/

/** One file for each trade. `damaged` has the files that cannot be read: one bad file must not stop the others. */
export function openStore(dir: string): Store & { damaged: string[] } {
  const folder = join(dir, 'trades')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const spendsPath = join(dir, 'spends.json')
  const damaged: string[] = []
  const read = (path: string): unknown => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') damaged.push(path)
      return null
    }
  }
  const trades = new Map<string, Watched>()
  for (const name of readdirSync(folder)) {
    const id = TRADE.exec(name)?.[1]
    const trade = id && (read(join(folder, name)) as Watched | null)
    if (id && trade) trades.set(id, trade)
  }
  const store: Store & { damaged: string[] } = {
    trades,
    spends: (read(spendsPath) as Spend[] | null) ?? [],
    damaged,
    saveTrade(id, trade) {
      const path = join(folder, `${id}.json`)
      if (trade) {
        writeSafely(path, JSON.stringify(trade))
        trades.set(id, trade)
      } else {
        rmSync(path, { force: true })
        trades.delete(id)
      }
    },
    saveSpends(spends) {
      writeSafely(spendsPath, JSON.stringify(spends))
      store.spends = spends
    },
  }
  return store
}
