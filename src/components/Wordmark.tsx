export function BitcoinB({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `btc-b ${className}` : 'btc-b'}
      viewBox="-4 -160 160 184"
      aria-hidden="true"
      focusable="false"
    >
      <g transform="skewX(-16.962)">
        <path
          d="M0 -137H66.54C91.99 -137 105.69 -123.3 105.69 -104.71C105.69 -90.03 97.86 -79.46 85.14 -74.37C100.79 -69.67 110.58 -57.54 110.58 -40.12C110.58 -15.66 94.92 0 67.52 0H0ZM23.49 -115.47H63.61C75.35 -115.47 81.22 -110.77 81.22 -102.16C81.22 -93.55 75.35 -88.46 63.61 -88.46H23.49ZM23.49 -63.8H65.56C78.29 -63.8 85.14 -57.15 85.14 -45.41C85.14 -33.66 78.29 -25.44 65.56 -25.44H23.49Z"
          fillRule="evenodd"
        />
        <rect x="34.45" y="-155.59" width="9.79" height="174.19" rx="1.76" />
        <rect x="57.54" y="-155.59" width="9.79" height="174.19" rx="1.76" />
      </g>
    </svg>
  )
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <strong className={className ? `wordmark ${className}` : 'wordmark'}>
      <span className="visually-hidden">₿Fire</span>
      <BitcoinB />
      <i aria-hidden="true">Fire</i>
    </strong>
  )
}

export { Wordmark as BFireWordmark }
