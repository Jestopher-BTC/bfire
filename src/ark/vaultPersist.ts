type VaultPersistListener = () => void | Promise<void>

let listener: VaultPersistListener | null = null
let pending: Promise<void> = Promise.resolve()

export function setVaultPersistListener(next: VaultPersistListener | null): void {
  listener = next
}

export function notifyPendingSwapVaultChange(): void {
  if (!listener) return
  pending = pending
    .then(() => listener?.())
    .catch(() => {
      // Vault reseal is best-effort; local pending-swap storage still holds the record.
    })
}

export async function flushPendingSwapVault(): Promise<void> {
  await pending
}
