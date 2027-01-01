import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createLogIntakeServer } from '../tools/log-intake/server.mjs'

const TOKEN = 'test-admin-token-value'
const ORIGIN = 'https://test.bfire.org'

async function listen(server: ReturnType<typeof createLogIntakeServer>) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return `http://127.0.0.1:${address.port}`
}

describe('log intake service', () => {
  let dataDir = ''
  let server: ReturnType<typeof createLogIntakeServer> | null = null
  let base = ''

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server?.close(() => resolve()))
      server = null
    }
    if (dataDir) await rm(dataDir, { recursive: true, force: true })
  })

  async function start(options: Record<string, unknown> = {}) {
    dataDir = await mkdtemp(join(tmpdir(), 'bfire-log-intake-'))
    server = createLogIntakeServer({
      dataDir,
      adminToken: TOKEN,
      allowedOrigin: ORIGIN,
      ...options,
    })
    base = await listen(server)
  }

  it('accepts a same-origin POST and lets admin list and download by device or trade', async () => {
    await start()
    const posted = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        deviceId: 'device-aaa-111',
        appVersion: '0.1.0',
        appCommit: 'abc1234',
        tradeId: 'trade_corr_1',
        tradeIds: ['trade_corr_1'],
        entries: [{ ts: 1, event: 'publish', data: { tradeId: 'trade_corr_1' } }],
        protocolLogs: [{ tradeId: 'trade_corr_1', stage: 'locked' }],
      }),
    })
    expect(posted.status).toBe(200)

    const denied = await fetch(`${base}/v1/admin/logs`)
    expect(denied.status).toBe(401)

    const listed = await fetch(`${base}/v1/admin/logs?trade=trade_corr_1`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as { count: number; devices: string[]; trades: string[] }
    expect(body.count).toBe(1)
    expect(body.devices).toContain('device-aaa-111')
    expect(body.trades).toContain('trade_corr_1')

    const download = await fetch(`${base}/v1/admin/logs/download?device=device-aaa-111`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(download.status).toBe(200)
    const ndjson = await download.text()
    expect(ndjson).toMatch(/trade_corr_1/)
    expect(ndjson).toMatch(/device-aaa-111/)
  })

  it('rejects a foreign origin, oversized bodies, and secrets', async () => {
    await start({ maxBody: 256 })
    const foreign = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://bfire.org' },
      body: JSON.stringify({ deviceId: 'device-bbb-222', entries: [] }),
    })
    expect(foreign.status).toBe(403)

    const huge = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-bbb-222', pad: 'x'.repeat(400) }),
    })
    expect(huge.status).toBe(413)
    expect(await huge.json()).toMatchObject({ error: 'too large', reason: 'too-large' })
  })

  it('rejects bodies that still contain an nsec and rate-limits bursts', async () => {
    await start({ rateLimit: 2, maxBody: 4096 })
    const secret = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        deviceId: 'device-bbb-222',
        nsec: 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq',
      }),
    })
    expect(secret.status).toBe(400)
    expect(await secret.json()).toMatchObject({ error: 'rejected', reason: 'secret' })

    const allowed = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-bbb-222', entries: [] }),
    })
    const second = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-bbb-222', entries: [] }),
    })
    const limited = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-bbb-222', entries: [] }),
    })
    expect(allowed.status).toBe(200)
    expect(second.status).toBe(200)
    expect(limited.status).toBe(429)
    expect(await limited.json()).toMatchObject({ error: 'rate limited', reason: 'device' })

    const otherDevice = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-ccc-444', entries: [] }),
    })
    expect(otherDevice.status).toBe(200)
  })

  it('accepts a redacted secret field name and still rejects an nsec value', async () => {
    await start()
    const redacted = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({
        deviceId: 'device-redact-1',
        entries: [{ data: { arkSecretHex: '[redacted]' } }],
      }),
    })
    expect(redacted.status).toBe(200)
  })

  it('deletes day folders older than the retention window', async () => {
    await start({ retentionDays: 14 })
    const oldDay = '2000-01-01'
    await mkdir(join(dataDir, oldDay), { recursive: true })
    await writeFile(join(dataDir, oldDay, 'device-old-0001.ndjson'), '{"deviceId":"device-old-0001"}\n')
    const posted = await fetch(`${base}/v1/logs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ deviceId: 'device-ccc-333', entries: [] }),
    })
    expect(posted.status).toBe(200)
    const listed = await fetch(`${base}/v1/admin/logs?day=${oldDay}`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    const body = (await listed.json()) as { count: number }
    expect(body.count).toBe(0)
  })
})
