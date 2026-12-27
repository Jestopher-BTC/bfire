import { useId, useRef, type ChangeEvent } from 'react'

function CameraIcon() {
  return (
    <svg className="photo-attach-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13.5" r="3.5" />
    </svg>
  )
}

function LibraryIcon() {
  return (
    <svg className="photo-attach-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="4" y="6" width="13" height="13" rx="2" />
      <path d="M8 6V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-1" />
      <path d="M7 15l2.5-3 2 2.5L14 12l3 4H7z" />
    </svg>
  )
}

export function PhotoAttachActions({
  disabled = false,
  onFiles,
  groupLabel,
  cameraInputLabel,
  libraryInputLabel,
  cameraButtonLabel = 'Take photo',
  libraryButtonLabel = 'Photo library',
}: {
  disabled?: boolean
  onFiles: (files: FileList | null) => void | Promise<void>
  groupLabel: string
  cameraInputLabel: string
  libraryInputLabel: string
  cameraButtonLabel?: string
  libraryButtonLabel?: string
}) {
  const groupId = useId()
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)

  async function handleChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    try {
      await onFiles(input.files)
    } finally {
      input.value = ''
    }
  }

  return (
    <div className="photo-attach" role="group" aria-labelledby={groupId}>
      <p id={groupId} className="photo-attach-label">
        {groupLabel}
      </p>
      <div className="photo-attach-actions">
        <button
          type="button"
          className="ghost tap"
          disabled={disabled}
          onClick={() => cameraRef.current?.click()}
        >
          <CameraIcon />
          {cameraButtonLabel}
        </button>
        <button
          type="button"
          className="ghost tap"
          disabled={disabled}
          onClick={() => libraryRef.current?.click()}
        >
          <LibraryIcon />
          {libraryButtonLabel}
        </button>
      </div>
      <input
        ref={cameraRef}
        className="photo-attach-input"
        type="file"
        accept="image/*"
        capture="environment"
        disabled={disabled}
        tabIndex={-1}
        aria-label={cameraInputLabel}
        onChange={(event) => void handleChange(event)}
      />
      <input
        ref={libraryRef}
        className="photo-attach-input"
        type="file"
        accept="image/*"
        multiple
        disabled={disabled}
        tabIndex={-1}
        aria-label={libraryInputLabel}
        onChange={(event) => void handleChange(event)}
      />
    </div>
  )
}
