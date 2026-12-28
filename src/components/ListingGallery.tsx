import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'

const SWIPE_THRESHOLD_PX = 48

function ExpandIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M3 6.2V3h3.2M13 6.2V3H9.8M3 9.8V13h3.2M13 9.8V13H9.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ListingPhotoLightbox({
  photos,
  index,
  alt = '',
  onClose,
  onIndex,
}: {
  photos: string[]
  index: number
  alt?: string
  onClose: () => void
  onIndex: (index: number) => void
}) {
  const titleId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const previouslyFocused = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const onIndexRef = useRef(onIndex)
  const swipeStartX = useRef<number | null>(null)
  const count = photos.length
  const safeIndex = count ? Math.min(Math.max(index, 0), count - 1) : 0
  const photo = photos[safeIndex]
  const photoAlt = alt
    ? count > 1
      ? `${alt} (${safeIndex + 1} of ${count})`
      : alt
    : count > 1
      ? `Listing photo ${safeIndex + 1} of ${count}`
      : 'Listing photo'

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    onIndexRef.current = onIndex
  }, [onIndex])

  useEffect(() => {
    previouslyFocused.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    closeRef.current?.focus()
    const node = dialogRef.current

    function go(next: number) {
      if (count <= 1) return
      onIndexRef.current((next + count) % count)
    }

    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        go(safeIndex + 1)
        return
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        go(safeIndex - 1)
        return
      }
      if (event.key !== 'Tab' || !node) return
      const focusable = [...node.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])')].filter(
        (item) => !item.hasAttribute('disabled'),
      )
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = previousOverflow
      previouslyFocused.current?.focus()
    }
  }, [count, safeIndex])

  function go(next: number) {
    if (count <= 1) return
    onIndex((next + count) % count)
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    swipeStartX.current = event.clientX
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (swipeStartX.current == null) return
    const delta = event.clientX - swipeStartX.current
    swipeStartX.current = null
    if (Math.abs(delta) < SWIPE_THRESHOLD_PX) return
    if (delta < 0) go(safeIndex + 1)
    else go(safeIndex - 1)
  }

  if (!photo) return null

  return createPortal(
    <div
      className="listing-photo-lightbox-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCloseRef.current()
      }}
    >
      <div
        ref={dialogRef}
        className="listing-photo-lightbox"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onCloseRef.current()
        }}
        onPointerDown={onPointerDown}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          swipeStartX.current = null
        }}
      >
        <h2 id={titleId} className="visually-hidden">
          {count > 1 ? `Full listing photo ${safeIndex + 1} of ${count}` : 'Full listing photo'}
        </h2>
        <button
          ref={closeRef}
          type="button"
          className="listing-photo-lightbox-close tap"
          aria-label="Close full image"
          onClick={onClose}
        >
          ×
        </button>
        {count > 1 ? (
          <>
            <button
              type="button"
              className="listing-photo-lightbox-nav prev tap"
              aria-label="Previous photo"
              onClick={() => go(safeIndex - 1)}
            >
              ‹
            </button>
            <button
              type="button"
              className="listing-photo-lightbox-nav next tap"
              aria-label="Next photo"
              onClick={() => go(safeIndex + 1)}
            >
              ›
            </button>
            <p className="listing-photo-lightbox-count" aria-live="polite">
              {safeIndex + 1} / {count}
            </p>
          </>
        ) : null}
        <img className="listing-photo-lightbox-image" src={photo} alt={photoAlt} />
      </div>
    </div>,
    document.body,
  )
}

export function ListingGallery({ images, alt = '' }: { images: string[]; alt?: string }) {
  const photos = images.filter(Boolean)
  const [index, setIndex] = useState(0)
  const [lightboxOpen, setLightboxOpen] = useState(false)
  const safeIndex = photos.length ? Math.min(index, photos.length - 1) : 0
  const current = photos[safeIndex] || '/listings/camera.svg'
  const count = photos.length
  const viewerPhotos = count ? photos : [current]

  function go(next: number) {
    if (!count) return
    setIndex((next + count) % count)
  }

  const hero = (
    <button
      type="button"
      className="listing-hero-open tap"
      aria-label="View full image"
      onClick={() => setLightboxOpen(true)}
    >
      <img className="item-hero" src={current} alt={alt} />
      <span className="listing-hero-expand" aria-hidden="true">
        <ExpandIcon />
      </span>
    </button>
  )

  const lightbox = lightboxOpen ? (
    <ListingPhotoLightbox
      photos={viewerPhotos}
      index={safeIndex}
      alt={alt}
      onClose={() => setLightboxOpen(false)}
      onIndex={setIndex}
    />
  ) : null

  if (count <= 1) {
    return (
      <div className="listing-gallery">
        <div className="listing-gallery-stage">{hero}</div>
        {lightbox}
      </div>
    )
  }

  return (
    <div className="listing-gallery">
      <div className="listing-gallery-stage">
        {hero}
        <button type="button" className="gallery-nav prev tap" onClick={() => go(safeIndex - 1)} aria-label="Previous photo">
          ‹
        </button>
        <button type="button" className="gallery-nav next tap" onClick={() => go(safeIndex + 1)} aria-label="Next photo">
          ›
        </button>
        <p className="gallery-count" aria-live="polite">
          {safeIndex + 1} / {count}
        </p>
      </div>
      <div className="gallery-thumbs" role="tablist" aria-label="Listing photos">
        {photos.map((url, photoIndex) => (
          <button
            key={`${url}-${photoIndex}`}
            type="button"
            role="tab"
            aria-selected={photoIndex === safeIndex}
            className={photoIndex === safeIndex ? 'gallery-thumb on tap' : 'gallery-thumb tap'}
            onClick={() => setIndex(photoIndex)}
          >
            <img src={url} alt="" />
          </button>
        ))}
      </div>
      <div className="gallery-dots" aria-hidden="true">
        {photos.map((url, photoIndex) => (
          <span key={`${url}-dot-${photoIndex}`} className={photoIndex === safeIndex ? 'gallery-dot on' : 'gallery-dot'} />
        ))}
      </div>
      {lightbox}
    </div>
  )
}
