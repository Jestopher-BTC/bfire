#!/usr/bin/env node
/**
 * Tiny Mutinynet tester log intake.
 * POST /v1/logs  — browser uploads from test.bfire.org
 * GET  /v1/admin/logs and /v1/admin/logs/download — bearer token
 * GET  /health
 */
import { createServer } from 'node:http'
import { mkdir, readdir, readFile, rm, stat, appendFile } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { timingSafeEqual } from 'node:crypto'

const DEFAULT_PORT = 8798
const DEFAULT_HOST = '127.0.0.1'
const DEFAULT_ORIGIN = 'https://test.bfire.org'
const DEFAULT_MAX_BODY = 256 * 1024
const DEFAULT_RETENTION_DAYS = 14
const DEFAULT_RATE_LIMIT = 30
const DEFAULT_RATE_WINDOW_MS = 60_000
const DEVICE_ID_RE = /^[a-zA-Z0-9._-]{8,80}$/
const TRADE_ID_RE = /^[a-zA-Z0-9._:-]{1,120}$/
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const NSEC_RE = /nsec1[a-z0-9]+/i

function envInt(name, fallback) {
  const raw = process.env[name]
  if (raw == null || raw === '') return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function dayStamp(date = new Date()) {
  return date.toISOString().slice(0, 10)
}

function json(response, status, value) {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

function clientIp(request) {
  const forwarded = String(request.headers['x-forwarded-for'] ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (forwarded.length) return forwarded.at(-1)
  return request.socket.remoteAddress || 'unknown'
}

function originAllowed(request, allowedOrigin) {
  const origin = String(request.headers.origin ?? '')
  if (origin === allowedOrigin) return true
  const referer = String(request.headers.referer ?? '')
  return referer === allowedOrigin || referer.startsWith(`${allowedOrigin}/`)
}

function bearerOk(request, token) {
  if (!token) return false
  const header = String(request.headers.authorization ?? '')
  const prefix = 'Bearer '
  if (!header.startsWith(prefix)) return false
  const given = Buffer.from(header.slice(prefix.length))
  const expected = Buffer.from(token)
  if (given.length !== expected.length) return false
  return timingSafeEqual(given, expected)
}

async function readBody(request, maxBody) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBody) {
      const error = new Error('too large')
      error.status = 413
      throw error
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function safeDeviceId(value) {
  return typeof value === 'string' && DEVICE_ID_RE.test(value) ? value : null
}

function collectTradeIds(payload) {
  const ids = new Set()
  if (typeof payload.tradeId === 'string' && TRADE_ID_RE.test(payload.tradeId)) ids.add(payload.tradeId)
  if (Array.isArray(payload.tradeIds)) {
    for (const id of payload.tradeIds) {
      if (typeof id === 'string' && TRADE_ID_RE.test(id)) ids.add(id)
    }
  }
  if (Array.isArray(payload.entries)) {
    for (const entry of payload.entries) {
      const tradeId = entry && typeof entry === 'object' ? entry.data?.tradeId : undefined
      if (typeof tradeId === 'string' && TRADE_ID_RE.test(tradeId)) ids.add(tradeId)
    }
  }
  if (Array.isArray(payload.protocolLogs)) {
    for (const log of payload.protocolLogs) {
      const tradeId = log && typeof log === 'object' ? log.tradeId : undefined
      if (typeof tradeId === 'string' && TRADE_ID_RE.test(tradeId)) ids.add(tradeId)
    }
  }
  return [...ids]
}

function payloadLooksSecret(text) {
  if (NSEC_RE.test(text)) return true
  return /"?(nsec|secretHex|arkSecretHex|tradeSecretHex|buyerSecret|sellerSecret|mnemonic|seedPhrase)"?\s*:\s*"(?!\[redacted\])[^"]+"/i.test(text)
}

async function listDays(dataDir) {
  try {
    const names = await readdir(dataDir)
    return names.filter((name) => DAY_RE.test(name)).sort()
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
}

async function pruneRetention(dataDir, retentionDays) {
  const cutoff = new Date()
  cutoff.setUTCDate(cutoff.getUTCDate() - retentionDays)
  const cutoffDay = dayStamp(cutoff)
  for (const day of await listDays(dataDir)) {
    if (day < cutoffDay) {
      await rm(join(dataDir, day), { recursive: true, force: true })
    }
  }
}

async function readNdjson(file) {
  try {
    const text = await readFile(file, 'utf8')
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      })
      .filter(Boolean)
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
}

export function createLogIntakeServer(options = {}) {
  const dataDir = resolve(options.dataDir ?? process.env.DATA_DIR ?? './log-intake-data')
  const allowedOrigin = options.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? DEFAULT_ORIGIN
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN ?? ''
  const maxBody = options.maxBody ?? envInt('MAX_BODY', DEFAULT_MAX_BODY)
  const retentionDays = options.retentionDays ?? envInt('RETENTION_DAYS', DEFAULT_RETENTION_DAYS)
  const rateLimit = options.rateLimit ?? envInt('RATE_LIMIT', DEFAULT_RATE_LIMIT)
  const rateWindowMs = options.rateWindowMs ?? envInt('RATE_WINDOW_MS', DEFAULT_RATE_WINDOW_MS)
  const hits = new Map()
  const deviceHits = new Map()
  const ipRateLimit = options.ipRateLimit ?? envInt('IP_RATE_LIMIT', rateLimit * 4)

  const pruneTimer = setInterval(() => {
    void pruneRetention(dataDir, retentionDays)
  }, 60 * 60 * 1000)
  pruneTimer.unref()

  const rateTimer = setInterval(() => {
    const now = Date.now()
    for (const [ip, slot] of hits) {
      if (now - slot.start >= rateWindowMs) hits.delete(ip)
    }
    for (const [device, slot] of deviceHits) {
      if (now - slot.start >= rateWindowMs) deviceHits.delete(device)
    }
  }, rateWindowMs)
  rateTimer.unref()

  function allowSlot(map, key, limit) {
    const now = Date.now()
    const slot = map.get(key)
    if (!slot || now - slot.start >= rateWindowMs) {
      map.set(key, { start: now, count: 1 })
      return true
    }
    slot.count += 1
    return slot.count <= limit
  }

  function allowRate(ip) {
    return allowSlot(hits, ip, ipRateLimit)
  }

  function allowDeviceRate(deviceId) {
    return allowSlot(deviceHits, deviceId, rateLimit)
  }

  async function handlePostLogs(request, response) {
    if (!originAllowed(request, allowedOrigin)) {
      return json(response, 403, { error: 'origin not allowed', reason: 'origin' })
    }
    const ip = clientIp(request)
    if (!allowRate(ip)) return json(response, 429, { error: 'rate limited', reason: 'ip' })
    const contentType = String(request.headers['content-type'] ?? '')
    if (!contentType.toLowerCase().includes('application/json')) {
      return json(response, 415, { error: 'expected application/json', reason: 'content-type' })
    }
    let text
    try {
      text = await readBody(request, maxBody)
    } catch (error) {
      return json(response, error.status === 413 ? 413 : 400, {
        error: error.status === 413 ? 'too large' : 'invalid body',
        reason: error.status === 413 ? 'too-large' : 'invalid-body',
      })
    }
    if (payloadLooksSecret(text)) return json(response, 400, { error: 'rejected', reason: 'secret' })
    let payload
    try {
      payload = JSON.parse(text)
    } catch {
      return json(response, 400, { error: 'invalid json', reason: 'invalid-json' })
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return json(response, 400, { error: 'invalid json', reason: 'invalid-json' })
    }
    const deviceId = safeDeviceId(payload.deviceId)
    if (!deviceId) return json(response, 400, { error: 'deviceId required', reason: 'device-id' })
    if (!allowDeviceRate(deviceId)) return json(response, 429, { error: 'rate limited', reason: 'device' })
    const tradeIds = collectTradeIds(payload)
    const day = dayStamp()
    const dir = join(dataDir, day)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const record = {
      receivedAt: new Date().toISOString(),
      ip,
      deviceId,
      tradeId: typeof payload.tradeId === 'string' ? payload.tradeId : tradeIds[0] ?? null,
      tradeIds,
      appVersion: typeof payload.appVersion === 'string' ? payload.appVersion.slice(0, 40) : '',
      appCommit: typeof payload.appCommit === 'string' ? payload.appCommit.slice(0, 40) : '',
      network: typeof payload.network === 'string' ? payload.network.slice(0, 32) : '',
      sentAt: typeof payload.sentAt === 'string' ? payload.sentAt.slice(0, 40) : '',
      entries: Array.isArray(payload.entries) ? payload.entries.slice(0, 300) : [],
      protocolLogs: Array.isArray(payload.protocolLogs) ? payload.protocolLogs.slice(0, 16) : [],
    }
    await appendFile(join(dir, `${deviceId}.ndjson`), `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 })
    await pruneRetention(dataDir, retentionDays)
    return json(response, 200, { ok: true })
  }

  async function matchingRecords({ device, trade, day }) {
    const days = day ? (DAY_RE.test(day) ? [day] : []) : await listDays(dataDir)
    const matches = []
    for (const currentDay of days) {
      const dir = join(dataDir, currentDay)
      let files = []
      try {
        files = (await readdir(dir)).filter((name) => name.endsWith('.ndjson'))
      } catch (error) {
        if (error && error.code === 'ENOENT') continue
        throw error
      }
      for (const file of files) {
        const deviceId = file.slice(0, -'.ndjson'.length)
        if (device && deviceId !== device) continue
        const records = await readNdjson(join(dir, file))
        for (const record of records) {
          if (trade) {
            const ids = Array.isArray(record.tradeIds) ? record.tradeIds : []
            if (record.tradeId !== trade && !ids.includes(trade)) continue
          }
          matches.push({ day: currentDay, deviceId, record })
        }
      }
    }
    return matches
  }

  async function handleAdminList(request, response, url) {
    if (!bearerOk(request, adminToken)) return json(response, 401, { error: 'unauthorized' })
    const device = url.searchParams.get('device') || ''
    const trade = url.searchParams.get('trade') || ''
    const day = url.searchParams.get('day') || ''
    if (device && !safeDeviceId(device)) return json(response, 400, { error: 'invalid device' })
    if (trade && !TRADE_ID_RE.test(trade)) return json(response, 400, { error: 'invalid trade' })
    if (day && !DAY_RE.test(day)) return json(response, 400, { error: 'invalid day' })
    const matches = await matchingRecords({ device, trade, day })
    const devices = [...new Set(matches.map((item) => item.deviceId))].sort()
    const trades = [...new Set(matches.flatMap((item) => item.record.tradeIds ?? []))].sort()
    return json(response, 200, {
      count: matches.length,
      devices,
      trades,
      items: matches.map((item) => ({
        day: item.day,
        deviceId: item.deviceId,
        tradeId: item.record.tradeId ?? null,
        tradeIds: item.record.tradeIds ?? [],
        receivedAt: item.record.receivedAt,
        appVersion: item.record.appVersion,
        appCommit: item.record.appCommit,
        entries: Array.isArray(item.record.entries) ? item.record.entries.length : 0,
      })),
    })
  }

  async function handleAdminDownload(request, response, url) {
    if (!bearerOk(request, adminToken)) return json(response, 401, { error: 'unauthorized' })
    const device = url.searchParams.get('device') || ''
    const trade = url.searchParams.get('trade') || ''
    const day = url.searchParams.get('day') || ''
    if (!device && !trade) return json(response, 400, { error: 'device or trade required' })
    if (device && !safeDeviceId(device)) return json(response, 400, { error: 'invalid device' })
    if (trade && !TRADE_ID_RE.test(trade)) return json(response, 400, { error: 'invalid trade' })
    if (day && !DAY_RE.test(day)) return json(response, 400, { error: 'invalid day' })

    if (device && !trade && day) {
      const file = join(dataDir, day, `${device}.ndjson`)
      try {
        const info = await stat(file)
        response.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'cache-control': 'no-store',
          'content-length': info.size,
          'content-disposition': `attachment; filename="${device}-${day}.ndjson"`,
        })
        createReadStream(file).pipe(response)
        return
      } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error
      }
    }

    const matches = await matchingRecords({ device, trade, day })
    const body = matches.map((item) => JSON.stringify(item.record)).join('\n') + (matches.length ? '\n' : '')
    response.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store',
      'content-disposition': 'attachment; filename="bfire-logs.ndjson"',
    })
    response.end(body)
  }

  const server = createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? '/', 'http://127.0.0.1')
        if (url.pathname === '/health' && request.method === 'GET') {
          return json(response, 200, { ok: true })
        }
        if (url.pathname === '/v1/logs' && request.method === 'POST') {
          return await handlePostLogs(request, response)
        }
        if (url.pathname === '/v1/admin/logs' && request.method === 'GET') {
          return await handleAdminList(request, response, url)
        }
        if (url.pathname === '/v1/admin/logs/download' && request.method === 'GET') {
          return await handleAdminDownload(request, response, url)
        }
        return json(response, 404, { error: 'not found' })
      } catch {
        if (!response.headersSent) json(response, 500, { error: 'server error' })
      }
    })()
  })

  server.on('close', () => {
    clearInterval(pruneTimer)
    clearInterval(rateTimer)
  })

  return server
}

export async function startLogIntake(options = {}) {
  const host = options.host ?? process.env.HOST ?? DEFAULT_HOST
  const port = options.port ?? envInt('PORT', DEFAULT_PORT)
  const dataDir = resolve(options.dataDir ?? process.env.DATA_DIR ?? './log-intake-data')
  await mkdir(dataDir, { recursive: true, mode: 0o700 })
  await pruneRetention(dataDir, options.retentionDays ?? envInt('RETENTION_DAYS', DEFAULT_RETENTION_DAYS))
  const server = createLogIntakeServer({ ...options, dataDir })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(port, host, resolveListen)
  })
  return server
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isMain) {
  if (!process.env.ADMIN_TOKEN) {
    console.error('ADMIN_TOKEN is required')
    process.exit(1)
  }
  const server = await startLogIntake()
  const address = server.address()
  const shown = typeof address === 'object' && address ? `${address.address}:${address.port}` : String(address)
  console.log(`bfire log intake listening on ${shown}`)
}
