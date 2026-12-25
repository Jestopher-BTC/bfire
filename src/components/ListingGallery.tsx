import { useState } from 'react'

export function ListingGallery({ images, alt = '' }: { images: string[]; alt?: string }) {
  const photos = images.filter(Boolean)
  const [index, setIndex] = useState(0)
  const safeIndex = photos.length ? Math.min(index, photos.length - 1) : 0
  const current = photos[safeIndex] || '/listings/camera.svg'
  const count = photos.length

  function go(next: number) {
    if (!count) return
    setIndex((next + count) % count)
  }

  if (count <= 1) {
    return <img className="item-hero" src={current} alt={alt} />
  }

  return (
    <div className="listing-gallery">
      <div className="listing-gallery-stage">
        <img className="item-hero" src={current} alt={alt} />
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
    </div>
  )
}
