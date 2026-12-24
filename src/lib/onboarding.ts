import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export interface OnboardingRecord {
  complete: boolean
  pubkey: string
  completedAt: number
}

export function readOnboarding(): OnboardingRecord | null {
  const stored = loadJson<OnboardingRecord | null>(STORAGE_KEYS.onboarding, null)
  if (!stored || typeof stored !== 'object' || !stored.complete || !stored.pubkey) return null
  return stored
}

export function markOnboardingComplete(pubkey: string): OnboardingRecord {
  const record: OnboardingRecord = {
    complete: true,
    pubkey,
    completedAt: Math.floor(Date.now() / 1000),
  }
  saveJson(STORAGE_KEYS.onboarding, record)
  return record
}

export function onboardingCompleteFor(pubkey: string | undefined | null): boolean {
  if (!pubkey) return false
  const record = readOnboarding()
  return Boolean(record?.complete && record.pubkey === pubkey)
}

export function needsOnboarding(session: { pubkey?: string; vaultUnlocked?: boolean; tradePubkey?: string } | null): boolean {
  if (!session?.pubkey) return true
  if (!session.vaultUnlocked || !session.tradePubkey) return true
  return !onboardingCompleteFor(session.pubkey)
}
