import { useState, useSyncExternalStore } from 'react'
import {
  TESTER_LOG_UPLOAD_LABEL,
  getTesterLogUploadView,
  setTesterLogUploadEnabled,
  subscribeTesterLogUpload,
  testerLogUploadAvailable,
} from '../lib/testerLogUpload'
import { SettingGroup, SettingRow } from './SettingRow'

function useTesterLogUploadView() {
  return useSyncExternalStore(subscribeTesterLogUpload, getTesterLogUploadView, getTesterLogUploadView)
}

export function TesterLogUploadSetting({ compact = false }: { compact?: boolean }) {
  const view = useTesterLogUploadView()
  const settings = view.settings
  const [available] = useState(() => testerLogUploadAvailable())
  if (!available) return null

  const body = (
    <>
      <p className="muted">
        Off by default. When on, this Mutinynet test build sends redacted protocol and sync logs to the
        test.bfire.org collector about every 30 seconds, and when you leave the page. Each upload includes a
        random device id, the app version and commit, and the trade id when a trade is open, so both people
        in one trade can be matched. It never sends keys, nsecs, seeds, mnemonics, wallet secrets, or raw
        message text.
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => setTesterLogUploadEnabled(event.target.checked)}
        />
        {TESTER_LOG_UPLOAD_LABEL}
      </label>
      <p className="muted">
        Device ID <span className="mono">{settings.deviceId}</span>
        {settings.enabled ? ' · sharing on' : ' · sharing off'}
      </p>
      {settings.enabled ? (
        <p className="muted" data-tester-log-upload-status="true">
          {view.label}
        </p>
      ) : null}
    </>
  )

  if (compact) {
    return (
      <article className="panel stack" data-tester-log-upload="compact">
        <h2>Send logs to the test collector</h2>
        {body}
      </article>
    )
  }

  return (
    <SettingGroup title="Mutinynet testing">
      <SettingRow id="tester-log-upload" title="Send redacted logs" value={settings.enabled ? 'On' : 'Off'}>
        {body}
      </SettingRow>
    </SettingGroup>
  )
}
