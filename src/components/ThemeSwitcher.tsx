import { useAppState } from '../state/AppState'
import type { Theme } from '../types'

function SunIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="3.1" fill="currentColor" />
      <g stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
        <path d="M8 1.4v1.6" />
        <path d="M8 13v1.6" />
        <path d="M1.4 8h1.6" />
        <path d="M13 8h1.6" />
        <path d="M3.2 3.2l1.1 1.1" />
        <path d="M11.7 11.7l1.1 1.1" />
        <path d="M12.8 3.2l-1.1 1.1" />
        <path d="M4.3 11.7l-1.1 1.1" />
      </g>
    </svg>
  )
}

function MoonIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M10.6 2.2A5.8 5.8 0 1 0 13.8 11 4.6 4.6 0 0 1 10.6 2.2Z"
        fill="currentColor"
      />
    </svg>
  )
}

const OPTIONS: { value: Theme; label: string; ariaLabel: string }[] = [
  { value: 'light', label: 'Light', ariaLabel: 'Light mode' },
  { value: 'dark', label: 'Dark', ariaLabel: 'Dark mode' },
]

export function ThemeSwitcher() {
  const { theme, setTheme } = useAppState()

  return (
    <div className="theme-switcher" role="group" aria-label="Appearance">
      {OPTIONS.map((option) => {
        const active = theme === option.value
        return (
          <button
            key={option.value}
            type="button"
            className={active ? 'theme-switcher-btn on tap' : 'theme-switcher-btn tap'}
            aria-pressed={active}
            aria-label={option.ariaLabel}
            onClick={() => setTheme(option.value)}
          >
            {option.value === 'light' ? <SunIcon /> : <MoonIcon />}
            <span>{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}
