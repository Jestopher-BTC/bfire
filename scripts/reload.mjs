import { writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
    server.on('error', reject)
  })
}

async function waitFor(url, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // Preview is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for ${url}`)
}

const port = await freePort()
const preview = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--bypass-lock'], {
  stdio: 'pipe',
  detached: true,
})

const origin = `http://127.0.0.1:${port}`

try {
  await waitFor(origin)
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || '/usr/local/bin/google-chrome',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })
  const page = await browser.newPage()
  page.setDefaultTimeout(20000)

  await page.goto(`${origin}/payout`, { waitUntil: 'networkidle' })
  await page.getByLabel('Lightning Address').fill('jesse@strike.me')
  await page.getByRole('button', { name: 'Save Lightning Address' }).click()
  await page.getByText('Currently saving payouts to jesse@strike.me.').waitFor()

  const photoPath = '/tmp/bfire-reload-photo.jpg'
  const photoPage = await browser.newPage()
  await photoPage.setContent('<canvas id="c" width="1200" height="800"></canvas>')
  const photoBytes = await photoPage.evaluate(async () => {
    const canvas = document.getElementById('c')
    const context = canvas.getContext('2d')
    context.fillStyle = '#c45c26'
    context.fillRect(0, 0, 1200, 800)
    context.fillStyle = '#fffaf3'
    context.font = '64px sans-serif'
    context.fillText('BFire camera', 80, 160)
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92))
    const buffer = await blob.arrayBuffer()
    return Array.from(new Uint8Array(buffer))
  })
  writeFileSync(photoPath, Buffer.from(photoBytes))
  await photoPage.close()

  await page.goto(`${origin}/sell`, { waitUntil: 'networkidle' })
  await page.getByLabel('Item title').fill('Reload film camera')
  await page.getByLabel('Price in sats').fill('45000')
  await page.getByLabel('Short description').fill('Includes strap and lens cap.')
  await page.getByLabel('Location (optional)').selectOption('Austin')
  await page.locator('input[type="file"]').setInputFiles(photoPath)
  await page.locator('img.photo-preview').waitFor()
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByLabel('Your Lightning Address').waitFor()

  await page.reload({ waitUntil: 'networkidle' })
  await page.getByText('Step 2 of 3').waitFor()
  assert((await page.getByLabel('Your Lightning Address').inputValue()) === 'jesse@strike.me', 'Sell payout step must survive reload')
  await page.getByRole('button', { name: 'Back' }).click()
  assert((await page.getByLabel('Item title').inputValue()) === 'Reload film camera', 'Sell title must survive reload')
  assert((await page.getByLabel('Short description').inputValue()) === 'Includes strap and lens cap.', 'Sell description must survive reload')
  assert((await page.getByLabel('Price in sats').inputValue()) === '45000', 'Sell price must survive reload')
  assert((await page.getByLabel('Location (optional)').inputValue()) === 'Austin', 'Sell location must survive reload')
  const previewSrc = await page.locator('img.photo-preview').getAttribute('src')
  assert(previewSrc?.startsWith('data:image/jpeg'), 'Sell photo must survive reload as a compressed JPEG')
  await page.getByRole('button', { name: 'Clear draft' }).waitFor()

  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByRole('button', { name: 'Publish listing' }).click()
  await page.getByRole('button', { name: 'Copy Link to Share' }).waitFor()
  const sharePath = await page.getByRole('link', { name: 'View listing' }).getAttribute('href')
  assert(sharePath?.startsWith('/item/'), 'published listing should have a share path')

  await page.reload({ waitUntil: 'networkidle' })
  await page.goto(`${origin}/`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Reload film camera' }).waitFor()

  await page.goto(`${origin}${sharePath}`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: 'Buy this item' }).click()
  await page.getByText('Your Next Step').waitFor()
  const tradeUrl = page.url()

  await page.reload({ waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Reload film camera' }).waitFor()
  await page.getByText('Your Next Step').waitFor()
  assert(page.url() === tradeUrl, 'active trade URL must survive reload')

  await page.goto(`${origin}/trades`, { waitUntil: 'networkidle' })
  await page.getByRole('heading', { name: 'Reload film camera' }).waitFor()

  await page.goto(`${origin}/payout`, { waitUntil: 'networkidle' })
  assert((await page.getByLabel('Lightning Address').inputValue()) === 'jesse@strike.me', 'saved Lightning Address must survive reload')
  await page.getByText('Currently saving payouts to jesse@strike.me.').waitFor()
  await page.getByRole('status').getByText('Practice mode').waitFor()
  await page.getByRole('link', { name: 'Settings' }).first().click()
  await page.getByRole('heading', { name: 'Mode, signer, and relays' }).waitFor()
  await page.getByRole('button', { name: 'Open Signer App (Primal / Amber)' }).waitFor()
  await page.getByRole('button', { name: 'Connect pasted signer' }).waitFor()
  await page.getByRole('button', { name: 'Save relays' }).waitFor()

  const stored = await page.evaluate(() => ({
    session: JSON.parse(localStorage.getItem('bfire:session') || 'null'),
    trades: JSON.parse(localStorage.getItem('bfire:trades') || '[]'),
    listings: JSON.parse(localStorage.getItem('bfire:listings') || '[]'),
    draft: localStorage.getItem('bfire:sellDraft'),
  }))
  assert(stored.session?.lud16 === 'jesse@strike.me', 'session Lightning Address must remain in localStorage')
  assert(stored.session?.pubkey, 'connected session must remain after reload')
  assert(stored.trades.length >= 1, 'active trades must remain in localStorage')
  const published = stored.listings.find((item) => item.title === 'Reload film camera')
  assert(published, 'published listing must remain in localStorage')
  assert(String(published.image || '').startsWith('data:image/jpeg'), 'published listing must keep the compressed photo')
  assert(stored.draft == null, 'published listings must clear the Sell draft')

  await browser.close()
  console.log('reload ok')
} finally {
  try {
    process.kill(-preview.pid, 'SIGTERM')
  } catch {
    preview.kill('SIGTERM')
  }
}
