import { useState, useSyncExternalStore } from 'react'
import {
  TESTER_LOG_UPLOAD_LABEL,
  getTesterLogUploadSettings,
  setTesterLogUploadEnabled,
  subscribeTesterLogUpload,
  testerLogUploadAvailable,
} from '../lib/testerLogUpload'
import { SettingGroup, SettingRow } from './SettingRow'

function useTesterLogUploadSettings() {
  return useSyncExternalStore(subscribeTesterLogUpload, getTesterLogUploadSettings, getTesterLogUploadSettings)
}

export function TesterLogUploadSetting({ compact = false }: { compact?: boolean }) {
  const settings = useTesterLogUploadSettings()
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
