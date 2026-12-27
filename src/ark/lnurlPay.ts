import { bolt11AmountMsats } from '../lib/bolt11'
import { isLightningAddress, normalizeLightningAddress } from '../lib/lightning'

const CORS_OR_NETWORK_FETCH = /failed to fetch|networkerror|load failed|network request failed/i

export function lightningAddressUnreachableMessage(domain: string): string {
  return `Could not get a Lightning invoice from ${domain}. Paste a BOLT11 invoice instead.`
}

export function isCorsOrNetworkFetchError(error: unknown): boolean {
  return error instanceof TypeError && CORS_OR_NETWORK_FETCH.test(error.message)
}

function canUseSameOriginLnurlProxy(): boolean {
  if (typeof globalThis.location === 'undefined') return false
  const protocol = globalThis.location.protocol
  return protocol === 'http:' || protocol === 'https:'
}

function assertInvoiceMatchesAmount(pr: string, amountSats: number): void {
  const msats = amountSats * 1000
  // LUD-06: the payer must check the amount, or the server can bill any sum up to the wallet balance.
  if (bolt11AmountMsats(pr) !== BigInt(msats)) {
    throw new Error('The Lightning Address returned an invoice for a different amount. No sats were sent.')
  }
}

async function invoiceFromLightningAddressDirect(address: string, amountSats: number): Promise<string> {
  const [name, domain] = address.split('@')
  const metaResponse = await fetch(`https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`)
  if (!metaResponse.ok) throw new Error(`Lightning Address lookup failed (${metaResponse.status})`)
  const meta = (await metaResponse.json()) as { callback?: string; minSendable?: number; maxSendable?: number }
  if (!meta.callback) throw new Error('Lightning Address did not return a callback')
  const msats = amountSats * 1000
  if (meta.minSendable && msats < meta.minSendable) throw new Error('Amount is below the Lightning Address minimum')
  if (meta.maxSendable && msats > meta.maxSendable) throw new Error('Amount is above the Lightning Address maximum')
  const callback = new URL(meta.callback)
  if (callback.protocol !== 'https:') throw new Error('Lightning Address callback must use https')
  callback.searchParams.set('amount', String(msats))
  const invoiceResponse = await fetch(callback)
  if (!invoiceResponse.ok) throw new Error(`Lightning Address invoice request failed (${invoiceResponse.status})`)
  const invoice = (await invoiceResponse.json()) as { pr?: string }
  if (!invoice.pr) throw new Error('Lightning Address did not return a BOLT11 invoice')
  assertInvoiceMatchesAmount(invoice.pr, amountSats)
  return invoice.pr
}

async function invoiceFromLnurlProxy(address: string, amountSats: number): Promise<string> {
  const params = new URLSearchParams({
    address,
    amountSats: String(amountSats),
  })
  const response = await fetch(`/api/lnurlp?${params.toString()}`)
  if (!response.ok) throw new Error(`Lightning Address proxy lookup failed (${response.status})`)
  const payload = (await response.json()) as { pr?: string }
  if (!payload.pr) throw new Error('Lightning Address did not return a BOLT11 invoice')
  // Never trust the proxy's amount: parse the BOLT11 invoice and match amountSats exactly.
  assertInvoiceMatchesAmount(payload.pr, amountSats)
  return payload.pr
}

export async function invoiceFromLightningAddress(lud16: string, amountSats: number): Promise<string> {
  const address = normalizeLightningAddress(lud16)
  if (!isLightningAddress(address)) throw new Error('Not a Lightning Address')
  const domain = address.split('@')[1] ?? address
  try {
    return await invoiceFromLightningAddressDirect(address, amountSats)
  } catch (error) {
    if (!isCorsOrNetworkFetchError(error)) throw error
    if (canUseSameOriginLnurlProxy()) {
      try {
        return await invoiceFromLnurlProxy(address, amountSats)
      } catch (proxyError) {
        if (proxyError instanceof Error && /different amount/.test(proxyError.message)) throw proxyError
        throw new Error(lightningAddressUnreachableMessage(domain))
      }
    }
    throw new Error(lightningAddressUnreachableMessage(domain))
  }
}
