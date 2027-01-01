export type ListingFeedPhase = 'loading' | 'ready' | 'retrying'

export interface ListingFeedStatus {
  phase: ListingFeedPhase
  answered: number
  total: number
}

export interface ListingFetchObserver {
  onEvent?: (event: import('nostr-tools').Event) => void
  onAnswered?: (answered: number, total: number) => void
  onSettled?: (info: { timedOut: boolean; eventCount: number; answered: number; total: number }) => void
}

export function listingFeedLoadingCopy(status: ListingFeedStatus): string {
  if (status.phase === 'retrying') return "Couldn't reach the relays, retrying"
  return `Loading listings from relays… ${status.answered} of ${status.total}`
}

export function listingFeedBusy(status: ListingFeedStatus): boolean {
  return status.phase !== 'ready'
}

export function nextListingRetryDelayMs(step: number): number {
  const capped = Math.max(0, Math.min(step, 3))
  return 2_000 * 2 ** capped
}

export function checkedAgoLabel(checkedAt: number | null, now: number): string {
  if (checkedAt == null) return ''
  const elapsed = Math.max(0, now - checkedAt)
  if (elapsed < 45_000) return 'Checked just now'
  const minutes = Math.max(1, Math.round(elapsed / 60_000))
  if (minutes === 1) return 'Checked 1 min ago'
  if (minutes < 60) return `Checked ${minutes} min ago`
  const hours = Math.max(1, Math.round(minutes / 60))
  return hours === 1 ? 'Checked 1 hour ago' : `Checked ${hours} hours ago`
}

export function relayLastSyncLabel(syncedAt: number | null, now: number): string {
  if (syncedAt == null) return 'Not synced yet'
  const elapsed = Math.max(0, now - syncedAt)
  if (elapsed < 45_000) return 'Synced just now'
  const minutes = Math.max(1, Math.round(elapsed / 60_000))
  if (minutes === 1) return 'Synced 1 min ago'
  if (minutes < 60) return `Synced ${minutes} min ago`
  const hours = Math.max(1, Math.round(minutes / 60))
  return hours === 1 ? 'Synced 1 hour ago' : `Synced ${hours} hours ago`
}
