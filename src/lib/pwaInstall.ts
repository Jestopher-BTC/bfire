import { loadJson, saveJson, STORAGE_KEYS } from './storage'

export type PwaInstallPlatform = 'ios' | 'android' | 'desktop'

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

export type PwaInstallState = {
  standalone: boolean
  canNativeInstall: boolean
  dismissed: boolean
  platform: PwaInstallPlatform
}

const listeners = new Set<() => void>()

let listening = false
let installed = false
let deferredPrompt: BeforeInstallPromptEvent | null = null
let snapshot: PwaInstallState = emptyState()

function emptyState(): PwaInstallState {
  return {
    standalone: false,
    canNativeInstall: false,
    dismissed: false,
    platform: 'desktop',
  }
}

function mediaMatches(query: string): boolean {
  try {
    return Boolean(window.matchMedia?.(query)?.matches)
  } catch {
    return false
  }
}

export function isStandaloneDisplay(): boolean {
  if (typeof window === 'undefined') return false
  if (installed) return true
  if (mediaMatches('(display-mode: standalone)') || mediaMatches('(display-mode: fullscreen)')) return true
  const nav = window.navigator as Navigator & { standalone?: boolean }
  return nav.standalone === true
}

export function isIosDevice(
  ua = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  platform = typeof navigator === 'undefined' ? '' : navigator.platform,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
): boolean {
  if (/iPhone|iPad|iPod/i.test(ua)) return true
  return platform === 'MacIntel' && maxTouchPoints > 1
}

export function detectInstallPlatform(
  ua = typeof navigator === 'undefined' ? '' : navigator.userAgent,
  platform = typeof navigator === 'undefined' ? '' : navigator.platform,
  maxTouchPoints = typeof navigator === 'undefined' ? 0 : navigator.maxTouchPoints,
): PwaInstallPlatform {
  if (isIosDevice(ua, platform, maxTouchPoints)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'desktop'
}

export function pwaInstallInstructions(platform: PwaInstallPlatform): string {
  if (platform === 'ios') return 'Tap Share, then Add to Home Screen.'
  if (platform === 'android') return 'Open the browser menu, then tap Install app or Add to Home screen.'
  return 'Open the browser menu, then choose Install app or Add to Home Screen.'
}

export function isPwaInstallDismissed(): boolean {
  return loadJson<boolean>(STORAGE_KEYS.pwaInstallDismissed, false) === true
}

export function dismissPwaInstall(): void {
  saveJson(STORAGE_KEYS.pwaInstallDismissed, true)
  refreshSnapshot()
}

function computeState(): PwaInstallState {
  return {
    standalone: isStandaloneDisplay(),
    canNativeInstall: Boolean(deferredPrompt),
    dismissed: isPwaInstallDismissed(),
    platform: detectInstallPlatform(),
  }
}

function statesEqual(a: PwaInstallState, b: PwaInstallState): boolean {
  return (
    a.standalone === b.standalone &&
    a.canNativeInstall === b.canNativeInstall &&
    a.dismissed === b.dismissed &&
    a.platform === b.platform
  )
}

function refreshSnapshot(): void {
  const next = computeState()
  if (statesEqual(snapshot, next)) return
  snapshot = next
  for (const listener of listeners) listener()
}

function onBeforeInstallPrompt(event: Event): void {
  event.preventDefault()
  deferredPrompt = event as BeforeInstallPromptEvent
  refreshSnapshot()
}

function onAppInstalled(): void {
  installed = true
  deferredPrompt = null
  refreshSnapshot()
}

export function listenForPwaInstall(): void {
  if (listening || typeof window === 'undefined') return
  listening = true
  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  window.addEventListener('appinstalled', onAppInstalled)
  try {
    const media = window.matchMedia?.('(display-mode: standalone)')
    media?.addEventListener?.('change', refreshSnapshot)
  } catch {
    // jsdom and older browsers may not support display-mode queries.
  }
  refreshSnapshot()
}

export function subscribePwaInstall(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPwaInstallState(): PwaInstallState {
  listenForPwaInstall()
  const next = computeState()
  if (!statesEqual(snapshot, next)) snapshot = next
  return snapshot
}

export function getPwaInstallServerState(): PwaInstallState {
  return emptyState()
}

export async function promptPwaInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const event = deferredPrompt
  if (!event) return 'unavailable'
  deferredPrompt = null
  refreshSnapshot()
  await event.prompt()
  const choice = await event.userChoice
  if (choice.outcome === 'accepted') {
    installed = true
    refreshSnapshot()
  }
  return choice.outcome
}

export function resetPwaInstallForTests(): void {
  if (typeof window !== 'undefined' && listening) {
    window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
    window.removeEventListener('appinstalled', onAppInstalled)
  }
  listening = false
  installed = false
  deferredPrompt = null
  snapshot = typeof window === 'undefined' ? emptyState() : computeState()
}
