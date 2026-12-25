export function BitcoinB({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `btc-b ${className}` : 'btc-b'}
      viewBox="0 0 72 96"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="24.2" y="2.5" width="6.2" height="14.5" rx="0.6" />
      <rect x="38.4" y="2.5" width="6.2" height="14.5" rx="0.6" />
      <rect x="24.2" y="79" width="6.2" height="14.5" rx="0.6" />
      <rect x="38.4" y="79" width="6.2" height="14.5" rx="0.6" />
      <path d="M14 16.5h27.4c13.6 0 22.4 6.6 22.4 16.6 0 6.6-3.8 11.6-10.2 13.8 8.2 2.2 13.4 8 13.4 16.2 0 11.2-9.6 17.4-24.2 17.4H14V16.5zm13.6 11.2v16.2h12.2c6.2 0 10-3 10-8.1s-3.8-8.1-10-8.1H27.6zm0 26.2v16.8h13.6c6.8 0 11-3.4 11-8.4s-4.2-8.4-11-8.4H27.6z" />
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
