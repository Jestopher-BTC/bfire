/**
 * The BFire watcher.
 *
 *   node index.js            Run the service.
 *   node index.js init       Make the key of the fee wallet, and show its address.
 *   node index.js status     Show the address and the balance of the fee wallet.
 *   node index.js withdraw <address>   Send all coins of the fee wallet to an address.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CSVMultisigTapscript, EsploraProvider, OnchainWallet, RestIndexerProvider, RestOperatorProvider, SingleKey } from '@arkade-os/sdk'
import { OPERATOR_PINS } from '../../src/ark/bondEscrow1/pins'
import type { BondNetwork } from '../../src/ark/bondEscrow1/terms'
import { bytesToHex, hexToBytes } from '../../src/lib/bytes'
import { createWatchServer } from './http'
import { openStore } from './store'
import { Watcher, type Limits } from './watcher'

const env = process.env
const number = (name: string, fallback: number) => {
  const value = env[name] ? Number(env[name]) : fallback
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} must be a whole number`)
  return value
}
const network = (env.NETWORK ?? 'bitcoin') as BondNetwork
const pin = OPERATOR_PINS[network]?.[0]
if (!pin) throw new Error('NETWORK must be bitcoin or mutinynet')
const STATE = env.STATE_DIR ?? './watch-state'
/** Not the operator's own explorer: the watcher must also see an attack that the operator helps. Mutinynet has no other one that works. */
const EXPLORER = env.EXPLORER_URL ?? (network === 'bitcoin' ? 'https://mempool.space/api' : 'https://mempool.mutinynet.arkade.sh/api')
const limits: Limits = {
  interval: number('CHECK_SECONDS', network === 'bitcoin' ? 3_600 : 300),
  dayFees: number('DAY_FEE_LIMIT', 50_000),
  minValue: number('MIN_TRADE_SATS', 1_000),
  maxTrades: number('MAX_TRADES', 5_000),
  maxPath: number('MAX_PATH', 400),
  walletLow: number('WALLET_LOW', 20_000),
  walletHigh: number('WALLET_HIGH', 200_000),
}
const KEY = join(STATE, 'fee-wallet.key')
const bitcoin = new EsploraProvider(EXPLORER, { forcePolling: true })
const log = (text: string) => console.log(`${new Date().toISOString()} ${text}`)

async function feeWallet() {
  if (!existsSync(KEY)) throw new Error('There is no fee wallet. Run "init" first')
  return OnchainWallet.create(SingleKey.fromHex(readFileSync(KEY, 'utf8').trim()), network, bitcoin)
}

/** An alert goes to the log and, if there is one, to a web address that accepts text, such as an ntfy topic. */
function tell(text: string) {
  log(`ALERT ${text}`)
  if (!env.ALERT_URL) return
  fetch(env.ALERT_URL, { method: 'POST', body: `BFire watcher: ${text}`, signal: AbortSignal.timeout(20_000) })
    .then((response) => { if (!response.ok) log(`The alert was refused: ${response.status}`) })
    .catch((error: unknown) => log(`The alert failed: ${String(error)}`))
}

/** The spec: two checks in the shorter delay. This asks for four, so that a restart or a fault leaves time. */
async function checkInterval() {
  const info = await new RestOperatorProvider(pin!.operator).getInfo()
  const seconds = (type: string, value: bigint) => Number(value) * (type === 'blocks' ? 600 : 1)
  const exit = seconds(info.unilateralExitDelay >= 512n ? 'seconds' : 'blocks', info.unilateralExitDelay)
  const { type, value } = CSVMultisigTapscript.decode(hexToBytes(info.checkpointTapscript)).params.timelock
  const shorter = Math.min(exit, seconds(type, value))
  if (limits.interval * 4 > shorter) tell(`CHECK_SECONDS is ${limits.interval}. It must be ${Math.floor(shorter / 4)} or less.`)
}

async function run() {
  const wallet = await feeWallet()
  const store = openStore(STATE)
  for (const path of store.damaged) tell(`Cannot read ${path}. This trade is not watched.`)
  const watcher = new Watcher({ store, source: new RestIndexerProvider(pin!.operator), bitcoin, wallet, limits, tell, operators: OPERATOR_PINS[network].map(({ operatorKey }) => operatorKey) })
  const port = number('PORT', 8797)
  const host = env.HOST ?? '127.0.0.1'
  createWatchServer(watcher, store.damaged, log).listen(port, host, () => log(`Watching ${store.trades.size} trades on ${network}. Listening on ${host}:${port}. Fee wallet ${wallet.address}`))
  // The operator can be gone at the time of a restart. Then the watch is most important, so it does not wait for this.
  checkInterval().catch((error: unknown) => log(`The operator did not answer: ${String(error)}`))
  for (;;) {
    await watcher.tick().catch((error: unknown) => tell(`A round failed: ${String(error)}`))
    // An outside service reports it if this call stops. A server that is down cannot report that itself.
    if (env.HEARTBEAT_URL && watcher.health().ok && store.damaged.length === 0) {
      await fetch(env.HEARTBEAT_URL, { signal: AbortSignal.timeout(20_000) }).catch((error: unknown) => log(`The heartbeat failed: ${String(error)}`))
    }
    await new Promise((resolve) => setTimeout(resolve, 60_000))
  }
}

async function withdraw(address: string | undefined) {
  if (!address) throw new Error('Give the address')
  const wallet = await feeWallet()
  const coins = await wallet.getCoins()
  const total = coins.reduce((sum, { value }) => sum + value, 0)
  const rate = Math.max(1, (await bitcoin.getFeeRate()) ?? 1)
  const amount = total - Math.ceil(rate * (60 + 58 * coins.length))
  log(`Sent ${amount} sats: ${await wallet.send({ address, amount, feeRate: rate })}`)
}

const [command, argument] = process.argv.slice(2)
try {
  if (!command) await run()
  else if (command === 'init') {
    mkdirSync(STATE, { recursive: true, mode: 0o700 })
    // "wx" refuses to replace a key.
    if (!existsSync(KEY)) writeFileSync(KEY, `${bytesToHex(crypto.getRandomValues(new Uint8Array(32)))}\n`, { flag: 'wx', mode: 0o600 })
    log(`Fee wallet: ${(await feeWallet()).address}`)
  } else if (command === 'status') {
    const wallet = await feeWallet()
    const coins = await wallet.getCoins()
    log(`Fee wallet: ${wallet.address}. ${coins.length} coins, ${coins.reduce((sum, { value }) => sum + value, 0)} sats.`)
  } else if (command === 'withdraw') await withdraw(argument)
  else throw new Error(`Unknown command: ${command}`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
