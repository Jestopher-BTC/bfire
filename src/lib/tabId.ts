/** One id per tab so shared diagnostic logs can show which page wrote a line. */
let tabId: string | null = null

function randomTabId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().slice(0, 8)
    }
  } catch {
    // Fall through to a short random hex id.
  }
  const bytes = new Uint8Array(4)
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(bytes)
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
    }
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256)
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function currentTabId(): string {
  if (!tabId) tabId = randomTabId()
  return tabId
}

/** Test helper: next currentTabId() call makes a fresh id. */
export function resetTabIdForTests(): void {
  tabId = null
}
