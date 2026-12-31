import { useEffect, useState, type ComponentType } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../state/AppState'
import {
  clearDiagnosticLog,
  exportDiagnosticLog,
  getDiagSettings,
  getDiagnosticLogCount,
  setDiagEnabled,
  setDiagRemoteEnabled,
  subscribeDiagLog,
} from '../lib/diagLog'
import { InlineConfirm } from '../components/InlineConfirm'
import { useActionFeedback } from '../state/ActionFeedback'

function DiagnosticLogViewer() {
  const { notify } = useActionFeedback()
  const [settings, setSettings] = useState(() => getDiagSettings())
  const [count, setCount] = useState(() => getDiagnosticLogCount())
  const [exported, setExported] = useState(() => exportDiagnosticLog())
  const [status, setStatus] = useState('')

  useEffect(() => {
    return subscribeDiagLog(() => {
      setSettings(getDiagSettings())
      setCount(getDiagnosticLogCount())
      setExported(exportDiagnosticLog())
    })
  }, [])

  function note(message: string) {
    setStatus(message)
    notify(message)
  }

  async function copyJson() {
    const json = JSON.stringify(exportDiagnosticLog(), null, 2)
    await navigator.clipboard.writeText(json)
    note('Diagnostic log copied.')
  }

  function downloadJson() {
    const json = JSON.stringify(exportDiagnosticLog(), null, 2)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `bfire-diag-${settings.deviceId}.json`
    link.click()
    URL.revokeObjectURL(url)
    note('Diagnostic log downloaded.')
  }

  return (
    <article className="panel stack diag-card" data-settings-logs="diagnostic">
      <h2>Diagnostic logging</h2>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => {
            setStatus('')
            setSettings(setDiagEnabled(event.target.checked))
          }}
        />
        Enable local diagnostic logging
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.remoteEnabled}
          disabled={!settings.enabled}
          onChange={(event) => setSettings(setDiagRemoteEnabled(event.target.checked))}
        />
        Stream logs to bfire.org collector (/api/debug-log)
      </label>
      <p className="muted">
        Device ID <span className="mono">{settings.deviceId}</span>
        {' · '}
        {count} stored event{count === 1 ? '' : 's'}
      </p>
      <p className="muted">
        Local diagnostic logging stays on this device by default. Remote streaming to the collector starts only after you create an account with sharing enabled, or if you turn this toggle on. Captures relay, trade-sync, and Arkade flow events without private keys or secrets. Turn either toggle off anytime.
      </p>
      <div className="role-switch">
        <button type="button" className="ghost tap" onClick={() => void copyJson()}>
          Copy JSON
        </button>
        <button type="button" className="ghost tap" onClick={downloadJson}>
          Download JSON
        </button>
        <button
          type="button"
          className="ghost tap"
          onClick={() => {
            clearDiagnosticLog()
            note('Diagnostic log cleared.')
          }}
        >
          Clear log
        </button>
      </div>
      {exported.entries.length ? (
        <pre data-log-viewer="diagnostic">{JSON.stringify(exported, null, 2)}</pre>
      ) : (
        <p className="muted">No diagnostic events stored on this device yet.</p>
      )}
      {status ? <InlineConfirm message={status} /> : null}
    </article>
  )
}

export function LogsPage() {
  const { trade } = useAppState()
  const [TesterLogUploadSetting, setTesterLogUploadSetting] = useState<ComponentType<{ compact?: boolean }> | null>(
    null,
  )

  useEffect(() => {
    if (import.meta.env.VITE_ARKADE_NETWORK !== 'mutinynet') return
    void import('../components/TesterLogUploadSetting').then((mod) => {
      setTesterLogUploadSetting(() => mod.TesterLogUploadSetting)
    })
  }, [])

  return (
    <section className="stack settings-page" data-settings-logs="page">
      <p className="kicker">Logs</p>
      <h1>Protocol & sync logs</h1>
      <p>
        Handshake, trade, and diagnostic logs stay on this page so Settings can stay short.
      </p>
      <p>
        <Link className="text-link tap" to="/settings">
          Back to Settings
        </Link>
      </p>

      {TesterLogUploadSetting ? <TesterLogUploadSetting compact /> : null}

      <DiagnosticLogViewer />

      <article className="panel stack" data-settings-logs="trade">
        <h2>Handshake and trade log</h2>
        {trade ? (
          <div className="stack">
            <h3>Handshake log</h3>
            {trade.handshake.length ? (
              trade.handshake.map((item) => (
                <pre key={item.id}>{JSON.stringify({ type: item.type, from: item.from, payload: item.payload }, null, 2)}</pre>
              ))
            ) : (
              <p className="muted">No trade messages on this device yet.</p>
            )}
            {trade.log.length ? (
              <>
                <h3>Trade log</h3>
                <pre data-log-viewer="trade">{trade.log.join('\n')}</pre>
              </>
            ) : (
              <p className="muted">No trade log lines on this device yet.</p>
            )}
          </div>
        ) : (
          <p className="muted">Open a trade to see its handshake log here.</p>
        )}
      </article>
    </section>
  )
}
