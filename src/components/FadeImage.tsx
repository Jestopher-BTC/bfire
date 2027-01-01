import { useEffect, useRef, useState, type ImgHTMLAttributes } from 'react'

export function FadeImage({ className, onLoad, onError, ...props }: ImgHTMLAttributes<HTMLImageElement>) {
  const ref = useRef<HTMLImageElement>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setLoaded(Boolean(ref.current?.complete))
  }, [props.src])

  return (
    <img
      {...props}
      ref={ref}
      className={[className, 'fade-image', loaded ? 'is-loaded' : ''].filter(Boolean).join(' ')}
      onLoad={(event) => {
        setLoaded(true)
        onLoad?.(event)
      }}
      onError={(event) => {
        setLoaded(true)
        onError?.(event)
      }}
    />
  )
}
