export const LIGHTNING_INVOICE_TIMEOUT_MS = 45_000

export const LIGHTNING_INVOICE_TIMEOUT_MESSAGE = 'Creating a Lightning invoice timed out. Try again.'

export async function withLightningInvoiceTimeout<T>(
  work: Promise<T>,
  timeoutMs = LIGHTNING_INVOICE_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(LIGHTNING_INVOICE_TIMEOUT_MESSAGE)), timeoutMs)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
