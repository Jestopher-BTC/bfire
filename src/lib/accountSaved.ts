import { loadJson, saveJson, STORAGE_KEYS } from './storage'

/** True once the person says they stored the recovery key for this account. */
export function isRecoverySaved(pubkey: string | undefined): boolean {
  return Boolean(pubkey) && loadJson<string>(STORAGE_KEYS.recoverySaved, '') === pubkey
}

export function markRecoverySaved(pubkey: string): void {
  saveJson(STORAGE_KEYS.recoverySaved, pubkey)
}
