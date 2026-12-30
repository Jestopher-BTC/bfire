/** Checks the v0.3 trade storage in a real browser: `npm run test:v03-store`. It needs Chrome or Chromium. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const assert = (condition, message) => { if (!condition) throw new Error(message) }
const server = await createServer({ configFile: false, root: process.cwd(), server: { host: '127.0.0.1', port: 0, hmr: false }, logLevel: 'error', appType: 'custom', optimizeDeps: { noDiscovery: true }, plugins: [{
  name: 'page', configureServer: ({ middlewares }) => { middlewares.use('/page', (_, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>store</title>') }) },
}] })
await server.listen()
const url = `http://127.0.0.1:${server.httpServer.address().port}`
const profile = mkdtempSync(join(tmpdir(), 'bfire-store-'))
const launch = () => chromium.launchPersistentContext(profile, { executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] })
const tab = async (browser) => {
  const page = await browser.newPage()
  await page.goto(`${url}/page`)
  await page.evaluate(async () => { const { BrowserStore } = await import('/src/state/v03/store.ts'); window.store = new BrowserStore('user-a'); window.other = new BrowserStore('user-b') })
  return page
}
try {
  let browser = await launch()
  const [first, second] = [await tab(browser), await tab(browser)]
  await first.evaluate(() => window.store.saveTrade({ id: 't', count: 0 }))

  // Two tabs change one record 100 times each. A lost change means that the lock does not work.
  const add = (page) => page.evaluate(async () => {
    for (let i = 0; i < 100; i++) await window.store.exclusive('trade:t', async () => { const record = await window.store.trade('t'); await window.store.saveTrade({ ...record, count: record.count + 1 }) })
  })
  await Promise.all([add(first), add(second)])
  assert((await second.evaluate(() => window.store.trade('t'))).count === 200, 'Two tabs lost a change')

  // A tab that closes in the middle of a task frees the lock for the other tab.
  await first.evaluate(() => { void window.store.exclusive('trade:t', () => new Promise(() => {})) })
  await first.close()
  await add(second)
  assert((await second.evaluate(() => window.store.trade('t'))).count === 300, 'A closed tab kept the lock')

  // A large record is written as a whole.
  await second.evaluate(() => window.store.saveTrade({ id: 'large', text: 'x'.repeat(5_000_000) }))
  await second.evaluate(async () => { await window.store.setFlag('refresh', true); await window.store.saveListing({ d: 'item' }) })
  assert((await second.evaluate(() => window.other.trades())).length === 0, 'Two users share their trades')

  // The process dies without a clean end.
  const pid = browser.browser()?.process?.()?.pid
  if (pid) process.kill(pid, 'SIGKILL')
  else await browser.close()
  browser = await launch()
  const after = await tab(browser)
  const kept = await after.evaluate(async () => ({ count: (await window.store.trade('t')).count, large: (await window.store.trade('large')).text.length, flag: await window.store.flag('refresh'), listings: (await window.store.listings()).length, none: await window.store.trade('none') }))
  assert(kept.count === 300 && kept.large === 5_000_000 && kept.flag && kept.listings === 1 && kept.none === null, `After a restart: ${JSON.stringify(kept)}`)
  await browser.close()
  console.log('v0.3 storage check passed')
} finally {
  await server.close()
}
