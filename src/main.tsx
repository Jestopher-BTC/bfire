import { Buffer } from 'buffer'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import * as arkPrimitives from './ark'
import { listenForPwaInstall } from './lib/pwaInstall'
import './styles.css'

// Keep the Arkade primitives in the production bundle so live trades can construct,
// verify, fund, and settle real VTXOs without a second code path.
;(globalThis as unknown as { __BFIRE_ARK__: typeof arkPrimitives }).__BFIRE_ARK__ = arkPrimitives

;(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer

registerSW({ immediate: true })
listenForPwaInstall()

// Mutinynet-only tester upload. Vite drops this import from mainnet builds.
if (import.meta.env.VITE_ARKADE_NETWORK === 'mutinynet') {
  void import('./lib/testerLogUpload').then((mod) => {
    mod.installTesterLogUpload()
  })
}

window.addEventListener('unhandledrejection', (event) => {
  const message = String(event.reason ?? '')
  if (
    message.includes('protected') ||
    message.includes('auth-required') ||
    message.includes('timed out') ||
    message.includes('relay') ||
    message.includes('connection failed') ||
    message.includes('WebSocket')
  ) {
    event.preventDefault()
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
