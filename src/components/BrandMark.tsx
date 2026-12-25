import { useId } from 'react'

export function BrandMark({ className }: { className?: string }) {
  const maskId = `campfire-c-${useId().replace(/:/g, '')}`
  return (
    <svg
      className={className ? `mark ${className}` : 'mark'}
      viewBox="0 0 64 64"
      aria-hidden="true"
      focusable="false"
    >
      <g transform="translate(2.781 1.702) scale(0.8991)">
        <mask id={maskId} maskUnits="userSpaceOnUse" x="-10" y="-10" width="84" height="84">
          <rect x="-10" y="-10" width="84" height="84" fill="white" />
          <g transform="translate(6 54.2) rotate(20) scale(0.5500)">
            <path
              d="M0 -70H34C47 -70 54 -63 54 -53.5C54 -46 50 -40.6 43.5 -38C51.5 -35.6 56.5 -29.4 56.5 -20.5C56.5 -8 48.5 0 34.5 0H0ZM13.0 -59H32.5C38.5 -59 41.5 -56.6 41.5 -52.2C41.5 -47.8 38.5 -45.2 32.5 -45.2H13.0ZM13.0 -32.6H33.5C40 -32.6 43.5 -29.2 43.5 -23.2C43.5 -17.2 40 -13 33.5 -13H13.0Z"
              fill="black"
              fillRule="evenodd"
              stroke="black"
              strokeWidth="9.09090909090909"
              strokeLinejoin="round"
            />
            <path
              d="M18.0 -76L23.6 -80.5V6.5L18.0 11Z"
              fill="black"
              stroke="black"
              strokeWidth="9.09090909090909"
              strokeLinejoin="round"
            />
            <path
              d="M30.0 -76L35.6 -80.5V6.5L30.0 11Z"
              fill="black"
              stroke="black"
              strokeWidth="9.09090909090909"
              strokeLinejoin="round"
            />
          </g>
        </mask>
        <g mask={`url(#${maskId})`}>
          <path d="M49.79 52.9L31.8 7.39L27.21 12.1L45.2 57.61Z" fill="var(--ink)" />
          <path d="M59.15 50.93L45.18 22.99L41.85 27.07L55.82 55.01Z" fill="var(--ink)" />
        </g>
        <g transform="translate(6 54.2) rotate(20) scale(0.5500)">
          <path
            d="M0 -70H34C47 -70 54 -63 54 -53.5C54 -46 50 -40.6 43.5 -38C51.5 -35.6 56.5 -29.4 56.5 -20.5C56.5 -8 48.5 0 34.5 0H0ZM13.0 -59H32.5C38.5 -59 41.5 -56.6 41.5 -52.2C41.5 -47.8 38.5 -45.2 32.5 -45.2H13.0ZM13.0 -32.6H33.5C40 -32.6 43.5 -29.2 43.5 -23.2C43.5 -17.2 40 -13 33.5 -13H13.0Z"
            fill="var(--ink)"
            fillRule="evenodd"
          />
          <path d="M18.0 -76L23.6 -80.5V6.5L18.0 11Z" fill="var(--ink)" />
          <path d="M30.0 -76L35.6 -80.5V6.5L30.0 11Z" fill="var(--ink)" />
        </g>
        <path
          d="M40.6 2C42.84 6.34 45.4 8.51 45.4 12.54C45.4 15.64 42.52 17.5 39 17.5C35.48 17.5 32.6 15.64 32.6 12.54C32.6 9.13 37.08 7.27 38.68 4.17C39.48 3.24 40.12 2.62 40.6 2Z"
          fill="var(--hearth-glow)"
        />
        <path
          d="M39.6 8C40.69 10.41 42.1 11.61 42.1 13.85C42.1 15.57 40.7 16.6 39 16.6C37.3 16.6 35.9 15.57 35.9 13.85C35.9 11.96 38.07 10.92 38.84 9.2C39.18 8.69 39.42 8.34 39.6 8Z"
          fill="#E0B15A"
        />
      </g>
    </svg>
  )
}
