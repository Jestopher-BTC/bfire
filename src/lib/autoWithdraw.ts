import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export function loadAutoWithdraw(): boolean {
  return loadJson<boolean>(STORAGE_KEYS.autoWithdraw, false) === true
}

export function saveAutoWithdraw(enabled: boolean): void {
  saveJson(STORAGE_KEYS.autoWithdraw, enabled)
}
