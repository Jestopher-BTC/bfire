import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

const BLOCKED_HOSTS = new Set(['localhost', 'localhost.localdomain'])

export interface LookupRecord {
  address: string
  family?: number
}

export type LookupFn = (hostname: string) => Promise<LookupRecord[]>

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0
}

function ipv4InCidr(ip: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask)
}

function expandIpv6(ip: string): string[] {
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

function mappedIpv4(ip: string): string | null {
  const parts = expandIpv6(ip)
  if (parts.slice(0, 5).every((part) => part === '0000') && parts[5] === 'ffff') {
    const hi = Number.parseInt(parts[6], 16)
    const lo = Number.parseInt(parts[7], 16)
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
  }
  return null
}

export function isBlockedIp(ip: string): boolean {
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

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase()
}

async function defaultLookup(hostname: string): Promise<LookupRecord[]> {
  return dnsLookup(hostname, { all: true, verbatim: true })
}

export async function assertPublicHttpsUrl(rawUrl: string | URL, lookupImpl: LookupFn = defaultLookup): Promise<URL> {
  let url: URL
  try {
    url = rawUrl instanceof URL ? rawUrl : new URL(String(rawUrl))
  } catch {
    throw new Error('URL is invalid')
  }
  if (url.protocol !== 'https:') throw new Error('URL must use https')
  if (url.username || url.password) throw new Error('URL must not include credentials')
  const hostname = hostnameOf(url)
  if (!hostname || BLOCKED_HOSTS.has(hostname) || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new Error('Host is not allowed')
  }
  if (isIP(hostname)) {
    if (isBlockedIp(hostname)) throw new Error('Host resolves to a private address')
    return url
  }
  const records = await lookupImpl(hostname)
  if (!records.length) throw new Error('Host did not resolve')
  if (records.some((record) => isBlockedIp(record.address))) {
    throw new Error('Host resolves to a private address')
  }
  return url
}

export function isAllowedImageUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:') return false
    if (url.username || url.password) return false
    const hostname = hostnameOf(url)
    if (!hostname || BLOCKED_HOSTS.has(hostname) || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
      return false
    }
    if (isIP(hostname) && isBlockedIp(hostname)) return false
    return true
  } catch {
    return false
  }
}
