export function normalizeRelayDraft(value: string): string {
  return value
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .join('\n')
}

export function settingsDraftDirty(input: {
  displayName: string
  savedDisplayName: string
  lud16: string
  savedLud16: string
  relays: string
  savedRelays: string
  blossom: string
  savedBlossom: string
}): boolean {
  return (
    input.displayName !== input.savedDisplayName ||
    input.lud16.trim() !== input.savedLud16.trim() ||
    normalizeRelayDraft(input.relays) !== normalizeRelayDraft(input.savedRelays) ||
    input.blossom.trim() !== input.savedBlossom.trim()
  )
}
