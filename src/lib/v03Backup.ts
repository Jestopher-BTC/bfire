import { loadJson, saveJson } from './storage'

const KEY = 'v03BackupTxids'

export function v03BackupSaved(txid: string): boolean {
  if (!txid) return false
  return loadJson<string[]>(KEY, []).includes(txid)
}

export function markV03BackupSaved(txids: Iterable<string>): void {
  const next = [...new Set([...loadJson<string[]>(KEY, []), ...txids].filter(Boolean))]
  saveJson(KEY, next)
}
