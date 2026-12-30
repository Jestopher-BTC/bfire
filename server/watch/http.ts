import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { Refused, type Terms, type Watcher } from './watcher'

const MAX_BODY = 512
const HOUR = 3_600_000
/** New trades from one address in one hour. A repeat of a known trade costs nothing, but counts too. */
const PER_ADDRESS = 60
/** Each new trade makes calls to the operator, so they go one after the other. */
const MAX_WAITING = 20

async function body(request: IncomingMessage): Promise<unknown> {
  let text = ''
  for await (const chunk of request) {
    text += chunk
    if (text.length > MAX_BODY) throw new Refused(413, 'The request is too large')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new Refused(400, 'The request is not JSON')
  }
}

function outpoint(value: unknown) {
  const { txid, vout } = (value ?? {}) as { txid?: unknown; vout?: unknown }
  if (typeof txid !== 'string' || !/^[0-9a-f]{64}$/.test(txid) || !Number.isInteger(vout) || (vout as number) < 0 || (vout as number) > 65_535) {
    throw new Refused(400, 'The request needs a txid and a vout')
  }
  return { txid, vout: vout as number }
}

const whole = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) > 0 && (value as number) <= max

function contractTerms(value: unknown): Terms | undefined {
  const { terms } = value as { terms?: Record<string, unknown> }
  if (terms === undefined) return undefined
  const { buyer, seller, deadline, exitDelay } = terms ?? {}
  // A lock time below 500,000,000 is a block height, and the contract uses seconds.
  if (![buyer, seller].every((key) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key)) || !whole(deadline, 0xffffffff) || deadline < 500_000_000 || !whole(exitDelay, 0xffff * 512)) {
    throw new Refused(400, 'The contract terms are not valid')
  }
  return { buyer: buyer as string, seller: seller as string, deadline, exitDelay }
}

/** `POST /watch/v1/trades` with `{txid, vout, terms?}`, and `GET /watch/v1/health`. No request shows which trades exist. */
export function createWatchServer(watcher: Pick<Watcher, 'add' | 'health'>, damaged: string[] = [], log: (text: string) => void = () => {}): Server {
  const seen = new Map<string, number>()
  const timer = setInterval(() => seen.clear(), HOUR)
  timer.unref()
  let waiting = 0
  let last: Promise<unknown> = Promise.resolve()

  const answer = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    response.end(JSON.stringify(value))
  }
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url?.split('?')[0]
    if (path === '/watch/v1/health' && request.method === 'GET') {
      const health = watcher.health()
      const ok = health.ok && damaged.length === 0
      return answer(response, ok ? 200 : 503, { ...health, ok, damaged: damaged.length })
    }
    if (path !== '/watch/v1/trades') throw new Refused(404, 'Not found')
    if (request.method !== 'POST') throw new Refused(405, 'Use POST')
    // Caddy sets the last entry. A client can write the others.
    const from = String(request.headers['x-forwarded-for'] ?? request.socket.remoteAddress).split(',').at(-1)!.trim()
    const count = (seen.get(from) ?? 0) + 1
    seen.set(from, count)
    if (count > PER_ADDRESS) throw new Refused(429, 'Too many requests. Try again in one hour')
    const sent = await body(request)
    const tip = outpoint(sent)
    const terms = contractTerms(sent)
    if (waiting >= MAX_WAITING) throw new Refused(503, 'The watcher is busy. Try again')
    waiting++
    const turn = last.then(() => watcher.add(tip, terms))
    last = turn.catch(() => {})
    try {
      answer(response, 200, { watching: true, ...(await turn) })
    } finally {
      waiting--
    }
  }
  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (error instanceof Refused) return answer(response, error.status, { error: error.message })
      log(`Request failed: ${error instanceof Error ? error.message : String(error)}`)
      answer(response, 502, { error: 'The watcher could not check this trade. Try again' })
    })
  })
  server.requestTimeout = 60_000
  server.on('close', () => clearInterval(timer))
  return server
}
