/** Build identity stamped on every exported or uploaded log. */
export function appVersion(): string {
  try {
    return typeof __BFIRE_APP_VERSION__ === 'string' && __BFIRE_APP_VERSION__ ? __BFIRE_APP_VERSION__ : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export function appCommit(): string {
  try {
    return typeof __BFIRE_APP_COMMIT__ === 'string' && __BFIRE_APP_COMMIT__ ? __BFIRE_APP_COMMIT__ : 'unknown'
  } catch {
    return 'unknown'
  }
}
