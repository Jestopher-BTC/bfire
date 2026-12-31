/**
 * Tiny Mutinynet gate for tester log upload.
 * Keep this file free of fetch, sendBeacon, and the intake URL so a mainnet
 * bundle can import Settings without pulling the upload path.
 */

function readNetworkEnv(): string | undefined {
  try {
    const value = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_ARKADE_NETWORK : undefined
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/** Compile-time: Vite replaces VITE_ARKADE_NETWORK. Mainnet builds become false. */
export function testerLogUploadBuildEnabled(): boolean {
  return readNetworkEnv() === 'mutinynet'
}

export function testerLogUploadHostAllowed(hostname: string | undefined | null): boolean {
  const host = (hostname ?? '').trim().toLowerCase()
  return host === 'test.bfire.org' || host === 'localhost' || host === '127.0.0.1'
}

/** Runtime: Mutinynet network plus the test host (or local preview). Never bfire.org. */
export function testerLogUploadRuntimeAllowed(
  hostname: string | undefined | null = typeof window !== 'undefined' ? window.location.hostname : '',
): boolean {
  if (!testerLogUploadBuildEnabled()) return false
  return testerLogUploadHostAllowed(hostname)
}
