import { Buffer } from 'buffer'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import * as arkPrimitives from './ark'
import { InstanceBlocked } from './components/InstanceBlocked'
import { getAppInstanceLock } from './lib/instanceLock'
import { listenForPwaInstall } from './lib/pwaInstall'
import './styles.css'

// Keep the Arkade primitives in the production bundle so live trades can construct,
// verify, fund, and settle real VTXOs without a second code path.
;(globalThis as unknown as { __BFIRE_ARK__: typeof arkPrimitives }).__BFIRE_ARK__ = arkPrimitives

;(globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer

registerSW({ immediate: true })
listenForPwaInstall()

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

const root = createRoot(document.getElementById('root')!)
const instanceLock = getAppInstanceLock()
let takingOver = false

function stopUploads(): void {
  if (import.meta.env.VITE_ARKADE_NETWORK !== 'mutinynet') return
  void import('./lib/testerLogUpload').then((mod) => {
    mod.stopTesterLogUpload()
  })
}

function startUploads(): void {
  // Mutinynet-only tester upload. Vite drops this import from mainnet builds.
  if (import.meta.env.VITE_ARKADE_NETWORK !== 'mutinynet') return
  void import('./lib/testerLogUpload').then((mod) => {
    mod.installTesterLogUpload()
  })
}

function paint(): void {
  if (instanceLock.role() === 'leader') {
    startUploads()
    root.render(
      <StrictMode>
        <App />
      </StrictMode>,
    )
    return
  }
  stopUploads()
  root.render(
    <StrictMode>
      <InstanceBlocked
        busy={takingOver}
        onUseHere={() => {
          takingOver = true
          paint()
          void instanceLock.takeOver().finally(() => {
            takingOver = false
            paint()
          })
        }}
      />
    </StrictMode>,
  )
}

instanceLock.subscribe(paint)
void instanceLock.start().then(paint)
