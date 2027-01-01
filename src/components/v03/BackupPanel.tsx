import { useEffect, useRef, useState } from 'react'
import { useV03 } from './runtime'

/** A dismissed file picker can deliver a click to the button underneath. Ignore that click. */
const PICKER_DISMISS_MS = 800

export function BackupPanel() {
  const runtime = useV03()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const pickerClosedAt = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = fileInput.current
    if (!input) return
    const onCancel = () => {
      pickerClosedAt.current = Date.now()
      input.value = ''
    }
    input.addEventListener('cancel', onCancel)
    return () => input.removeEventListener('cancel', onCancel)
  }, [])

  async function download() {
    setError('')
    try {
      const text = await runtime.saveBackup()
      const blob = new Blob([text], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'bfire-v03-backup.json'
      link.click()
      URL.revokeObjectURL(url)
      setNote('Backup saved.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The backup could not be saved')
    }
  }

  function resetPicker() {
    if (fileInput.current) fileInput.current.value = ''
  }

  function pickerDismissed() {
    pickerClosedAt.current = Date.now()
    resetPicker()
  }

  async function onFile(file: File | undefined) {
    resetPicker()
    if (!file || file.size === 0) {
      pickerDismissed()
      return
    }
    setError('')
    try {
      await runtime.restoreBackup(await file.text())
      setNote('Backup restored. Keep this app open while the copies are read.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The backup could not be restored')
    }
  }

  function restoreFromSeed() {
    if (Date.now() - pickerClosedAt.current < PICKER_DISMISS_MS) return
    void runtime.restoreFromSeed()
      .then(() => setNote('Reading copies from the relays.'))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Restore failed'))
  }

  return (
    <section className="panel stack" data-v03-backup="true">
      <h2>v0.3 backup and restore</h2>
      <p className="muted">
        Make a new backup after each lock and each change of the terms. A restore from the seed alone reads copies on the same relays.
        Finish any v0.2 funding that is in progress first. After a restore, a trade that is not locked must start again.
      </p>
      <button type="button" className="primary tap" onClick={() => void download()} disabled={!runtime.desk}>
        Save a backup
      </button>
      <label>
        Restore from a backup file
        <input
          ref={fileInput}
          type="file"
          accept="application/json"
          onChange={(event) => void onFile(event.target.files?.[0])}
        />
      </label>
      <button type="button" className="ghost tap" onClick={restoreFromSeed} disabled={!runtime.desk}>
        Restore from this seed
      </button>
      {runtime.restoring ? (
        <>
          <button type="button" className="primary tap" data-v03-end-restore="true" onClick={() => void runtime.finishRestore().then(() => setNote('Restore finished.'))}>
            Finish restore
          </button>
          <button type="button" className="ghost tap" data-v03-cancel-restore="true" onClick={() => void runtime.cancelRestore().then(() => setNote('Restore canceled.')).catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Restore could not be canceled'))}>
            Cancel restore
          </button>
        </>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
      {error ? <p className="error">{error}</p> : null}
    </section>
  )
}
