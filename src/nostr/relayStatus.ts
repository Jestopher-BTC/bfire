/**
 * nostr-tools stores SimplePool keys as URL.toString(), which adds a trailing slash.
 * Every publish, retry, reconnect, and status decision must use this helper.
 * A raw `status.get(appUrl)` misses an open socket.
 */
export function relayStatusLookupKeys(url: string): string[] {
  const trimmed = url.replace(/\/+$/, '')
  const keys = new Set<string>([url, trimmed, `${trimmed}/`])
  try {
    keys.add(new URL(url.includes('://') ? url : `wss://${url}`).toString())
  } catch {
    // Keep the raw forms when the relay string is not a URL.
  }
  return [...keys]
}

export function relayConnected(status: ReadonlyMap<string, boolean>, url: string): boolean {
  return relayStatusLookupKeys(url).some((key) => status.get(key) === true)
}

/**
 * Tear the pool down only when it has tracked sockets and every configured relay is down.
 * An empty map is "not started yet", not "all failed". Trailing-slash keys still count as up.
 */
export function shouldResetDisconnectedPool(status: ReadonlyMap<string, boolean>, urls: string[]): boolean {
  if (status.size === 0 || urls.length === 0) return false
  return urls.every((url) => !relayConnected(status, url))
}
