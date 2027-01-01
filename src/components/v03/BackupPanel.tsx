import { useEffect, useRef, useState } from 'react'
import { useV03 } from './runtime'
import { saveCopyFile } from './SaveCopyCard'

/** A dismissed file picker can deliver a click to the button underneath. Ignore that click. */
const PICKER_DISMISS_MS = 800

export function BackupPanel({ hideTitle = false }: { hideTitle?: boolean }) {
  const runtime = useV03()
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [lastOpened, setLastOpened] = useState('')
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
      await saveCopyFile(runtime.saveBackup)
      setNote('Copy saved.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The copy could not be saved')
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
      setLastOpened(file.name)
      setNote(`Opened ${file.name}. Keep BFire open while it finds the rest.`)
    } catch (caught) {
      const reason = caught instanceof Error ? caught.message : 'The copy could not be opened'
      setError(`Could not open ${file.name}. ${reason}`)
    }
  }

  function restoreFromSeed() {
    if (Date.now() - pickerClosedAt.current < PICKER_DISMISS_MS) return
    void runtime.restoreFromSeed()
      .then(() => setNote('Finding your trades. Keep BFire open.'))
      .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Restore failed'))
  }

  return (
    <section className="panel stack" data-v03-backup="true">
      {hideTitle ? null : <h2 className="section-heading">Copies and restore</h2>}
      <p className="muted">
        BFire keeps a locked online copy of your trades by itself. A file is a second copy, in case the online one is not complete.
        Use BFire on one device at a time. After a restore, a trade that was not locked must start again.
      </p>
      <button type="button" className="primary tap" onClick={() => void download()} disabled={!runtime.desk}>
        Save a copy
      </button>
      <label>
        Restore from a saved file
        <input
          ref={fileInput}
          type="file"
          accept="application/json"
          onChange={(event) => void onFile(event.target.files?.[0])}
        />
      </label>
      {lastOpened ? <p className="muted">Last opened: {lastOpened}</p> : null}
      <button type="button" className="ghost tap" onClick={restoreFromSeed} disabled={!runtime.desk}>
        Find my trades online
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
