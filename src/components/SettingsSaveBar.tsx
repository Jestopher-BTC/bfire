export function SettingsSaveBar({
  busy = false,
  onDiscard,
  onSave,
}: {
  busy?: boolean
  onDiscard: () => void
  onSave: () => void
}) {
  return (
    <div className="settings-save-bar" data-settings-save-bar="true" role="status">
      <p>Unsaved changes</p>
      <div className="settings-save-bar-actions">
        <button type="button" className="ghost tap" onClick={onDiscard} disabled={busy}>
          Discard
        </button>
        <button type="button" className="primary tap" onClick={onSave} disabled={busy}>
          {busy ? 'Saving…' : 'Save changes'}
        </button>
      </div>
    </div>
  )
}
