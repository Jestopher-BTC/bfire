#!/usr/bin/env node
/**
 * Same-origin LNURL-pay helper for BFire.
 *
 * Browsers cannot read LNURL metadata from hosts that omit CORS headers.
 * Run this next to the debug-log server and reverse-proxy GET /api/lnurlp
 * through Caddy:
 *
 *   PORT=8788 node server/lnurlp-proxy.mjs
 *
 * Query: /api/lnurlp?address=<lud16>&amountSats=<integer>
 * Response: { pr, minSendable, maxSendable } with Cache-Control: no-store
 *
 * The browser must still parse the BOLT11 invoice and check amountSats.
 */
import { createServer } from 'node:http'
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { pathToFileURL } from 'node:url'

export const LNURLP_ADDRESS_RE = /^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/
export const LNURLP_MAX_ADDRESS_LENGTH = 254
export const LNURLP_MIN_SATS = 1
export const LNURLP_MAX_SATS = 100_000_000
export const LNURLP_TIMEOUT_MS = 8_000
export const LNURLP_MAX_BYTES = 64 * 1024
export const LNURLP_MAX_REDIRECTS = 3

const BLOCKED_HOSTS = new Set(['localhost', 'localhost.localdomain'])

export function parseAmountSats(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const raw = String(value).trim()
  if (!/^[1-9][0-9]*$/.test(raw)) return null
  const amount = Number(raw)
  if (!Number.isInteger(amount) || amount < LNURLP_MIN_SATS || amount > LNURLP_MAX_SATS) return null
  return amount
}

export function parseLightningAddress(value) {
  if (typeof value !== 'string') return null
  const address = value.trim().toLowerCase()
  if (!address || address.length > LNURLP_MAX_ADDRESS_LENGTH) return null
  if (!LNURLP_ADDRESS_RE.test(address)) return null
  return address
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0
}

function ipv4InCidr(ip, base, bits) {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask)
}

function expandIpv6(ip) {
  const lower = ip.toLowerCase()
  if (lower.includes('.')) {
    const lastColon = lower.lastIndexOf(':')
    const ipv4 = lower.slice(lastColon + 1)
    if (isIP(ipv4) === 4) {
      const parts = ipv4.split('.').map(Number)
      const hi = ((parts[0] << 8) + parts[1]).toString(16)
      const lo = ((parts[2] << 8) + parts[3]).toString(16)
      return expandIpv6(`${lower.slice(0, lastColon)}:${hi}:${lo}`)
    }
  }
  const [head, tail] = lower.split('::')
  const headParts = head ? head.split(':') : []
  const tailParts = tail ? tail.split(':') : []
  const missing = 8 - headParts.length - tailParts.length
  const parts = lower.includes('::')
    ? [...headParts, ...Array(Math.max(missing, 0)).fill('0'), ...tailParts]
    : lower.split(':')
  return parts.map((part) => part.padStart(4, '0'))
}

function mappedIpv4(ip) {
  const parts = expandIpv6(ip)
  if (parts.slice(0, 5).every((part) => part === '0000') && parts[5] === 'ffff') {
    const hi = Number.parseInt(parts[6], 16)
    const lo = Number.parseInt(parts[7], 16)
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  }
  return null
}

export function isBlockedIp(ip) {
  const version = isIP(ip)
  if (version === 4) {
    return (
      ipv4InCidr(ip, '0.0.0.0', 8) ||
      ipv4InCidr(ip, '10.0.0.0', 8) ||
      ipv4InCidr(ip, '100.64.0.0', 10) ||
      ipv4InCidr(ip, '127.0.0.0', 8) ||
      ipv4InCidr(ip, '169.254.0.0', 16) ||
      ipv4InCidr(ip, '172.16.0.0', 12) ||
      ipv4InCidr(ip, '192.0.0.0', 24) ||
      ipv4InCidr(ip, '192.0.2.0', 24) ||
      ipv4InCidr(ip, '192.168.0.0', 16) ||
      ipv4InCidr(ip, '198.18.0.0', 15) ||
      ipv4InCidr(ip, '198.51.100.0', 24) ||
      ipv4InCidr(ip, '203.0.113.0', 24) ||
      ipv4InCidr(ip, '224.0.0.0', 4) ||
      ipv4InCidr(ip, '240.0.0.0', 4)
    )
  }
  if (version === 6) {
    const mapped = mappedIpv4(ip)
    if (mapped) return isBlockedIp(mapped)
    const parts = expandIpv6(ip)
    const first = Number.parseInt(parts[0], 16)
    if (parts.every((part) => part === '0000')) return true
    if (parts.slice(0, 7).every((part) => part === '0000') && parts[7] === '0001') return true
    if ((first & 0xfe00) === 0xfc00) return true
    if ((first & 0xffc0) === 0xfe80) return true
    if ((first & 0xff00) === 0xff00) return true
    if (parts[0] === '2001' && parts[1] === '0db8') return true
    return false
  }
  return true
}

function hostnameOf(url) {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
}

export async function assertPublicHttpsUrl(rawUrl, lookupImpl = defaultLookup) {
  let url
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl))
  } catch {
    throw Object.assign(new Error('URL is invalid'), { status: 400 })
  }
  if (url.protocol !== 'https:') {
    throw Object.assign(new Error('URL must use https'), { status: 400 })
  }
  if (url.username || url.password) {
    throw Object.assign(new Error('URL must not include credentials'), { status: 400 })
  }
  const hostname = hostnameOf(url)
  if (!hostname || BLOCKED_HOSTS.has(hostname) || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw Object.assign(new Error('Host is not allowed'), { status: 400 })
  }
  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) throw Object.assign(new Error('Host resolves to a private address'), { status: 400 })
    return url
  }
  const records = await lookupImpl(hostname)
  if (!records.length) throw Object.assign(new Error('Host did not resolve'), { status: 400 })
  if (records.some((record) => isBlockedIp(record.address))) {
    throw Object.assign(new Error('Host resolves to a private address'), { status: 400 })
  }
  return url
}

async function defaultLookup(hostname) {
  return dnsLookup(hostname, { all: true, verbatim: true })
}

async function readCappedBody(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw Object.assign(new Error('Response is too large'), { status: 502 })
  }
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > maxBytes) {
    throw Object.assign(new Error('Response is too large'), { status: 502 })
  }
  return buffer.toString('utf8')
}

export async function fetchPublicHttps(rawUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch
  const lookupImpl = options.lookupImpl ?? defaultLookup
  const timeoutMs = options.timeoutMs ?? LNURLP_TIMEOUT_MS
  const maxBytes = options.maxBytes ?? LNURLP_MAX_BYTES
  let current = await assertPublicHttpsUrl(rawUrl, lookupImpl)
  for (let hop = 0; hop <= LNURLP_MAX_REDIRECTS; hop += 1) {
    const response = await fetchImpl(current, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw Object.assign(new Error('Redirect is missing a Location header'), { status: 502 })
      current = await assertPublicHttpsUrl(new URL(location, current), lookupImpl)
      continue
    }
    const body = await readCappedBody(response, maxBytes)
    return { response, body, url: current }
  }
  throw Object.assign(new Error('Too many redirects'), { status: 502 })
}

function parseJson(body) {
  try {
    return JSON.parse(body)
  } catch {
    throw Object.assign(new Error('Lightning Address returned invalid JSON'), { status: 502 })
  }
}

export async function resolveLnurlPayInvoice(input) {
  const address = parseLightningAddress(input.address)
  const amountSats = parseAmountSats(input.amountSats)
  if (!address) throw Object.assign(new Error('Lightning Address is invalid'), { status: 400 })
  if (amountSats == null) throw Object.assign(new Error('amountSats is invalid'), { status: 400 })

  const [name, domain] = address.split('@')
  const metadataUrl = `https://${domain}/.well-known/lnurlp/${encodeURIComponent(name)}`
  const metadata = await fetchPublicHttps(metadataUrl, input)
  if (!metadata.response.ok) {
    throw Object.assign(new Error(`Lightning Address lookup failed (${metadata.response.status})`), { status: 502 })
  }
  const meta = parseJson(metadata.body)
  if (!meta || typeof meta.callback !== 'string' || !meta.callback) {
    throw Object.assign(new Error('Lightning Address did not return a callback'), { status: 502 })
  }
  const msats = amountSats * 1000
  if (meta.minSendable && msats < meta.minSendable) {
    throw Object.assign(new Error('Amount is below the Lightning Address minimum'), { status: 400 })
  }
  if (meta.maxSendable && msats > meta.maxSendable) {
    throw Object.assign(new Error('Amount is above the Lightning Address maximum'), { status: 400 })
  }
  const callback = new URL(meta.callback)
  callback.searchParams.set('amount', String(msats))
  const invoice = await fetchPublicHttps(callback, input)
  if (!invoice.response.ok) {
    throw Object.assign(new Error(`Lightning Address invoice request failed (${invoice.response.status})`), { status: 502 })
  }
  const payload = parseJson(invoice.body)
  if (!payload || typeof payload.pr !== 'string' || !payload.pr) {
    throw Object.assign(new Error('Lightning Address did not return a BOLT11 invoice'), { status: 502 })
  }
  return {
    pr: payload.pr,
    minSendable: typeof meta.minSendable === 'number' ? meta.minSendable : null,
    maxSendable: typeof meta.maxSendable === 'number' ? meta.maxSendable : null,
  }
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

export async function handleLnurlpRequest(req, res, deps = {}) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'Method not allowed' })
    return
  }
  let url
  try {
    url = new URL(req.url ?? '/', 'http://lnurlp.local')
  } catch {
    sendJson(res, 400, { error: 'Request URL is invalid' })
    return
  }
  if (url.pathname !== '/api/lnurlp') {
    sendJson(res, 404, { error: 'Not found' })
    return
  }
  try {
    const result = await resolveLnurlPayInvoice({
      address: url.searchParams.get('address'),
      amountSats: url.searchParams.get('amountSats'),
      ...deps,
    })
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    sendJson(res, 200, result)
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 502
    const message = error instanceof Error ? error.message : 'Lightning Address lookup failed'
    sendJson(res, status, { error: message })
  }
}

export function createLnurlpServer(deps = {}) {
  return createServer((req, res) => {
    void handleLnurlpRequest(req, res, deps)
  })
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
  const port = Number(process.env.PORT || 8788)
  const host = process.env.HOST || '127.0.0.1'
  createLnurlpServer().listen(port, host, () => {
    console.log(`LNURL-pay proxy listening on http://${host}:${port}/api/lnurlp`)
  })
}
