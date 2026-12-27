interface PasswordCredentialConstructor {
  new (data: { id: string; password: string; name?: string }): Credential
}

export const ACCOUNT_LOGIN_NAME = 'My BFire account'

/**
 * Asks the browser's own password manager to keep the recovery key. Chrome and Android support this call.
 * Returns true only when the browser took the request. The person can still decline, so the app asks them to confirm.
 */
export async function offerToPasswordManager(recoveryKey: string): Promise<boolean> {
  const Ctor = (globalThis as { PasswordCredential?: PasswordCredentialConstructor }).PasswordCredential
  if (!Ctor || typeof navigator === 'undefined' || !navigator.credentials?.store) return false
  try {
    await navigator.credentials.store(new Ctor({ id: ACCOUNT_LOGIN_NAME, name: ACCOUNT_LOGIN_NAME, password: recoveryKey }))
    return true
  } catch {
    return false
  }
}
