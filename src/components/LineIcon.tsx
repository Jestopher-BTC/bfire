const PATHS = {
  truck: 'M2 6h12v11H2zM14 10h4l4 4v3h-8M7 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17.500 20a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM8.500 12l2.500 2.500 4.500-5',
  return: 'M4 9h11a5 5 0 0 1 0 10H9M8 5L4 9l4 4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  lock: 'M5 11h14v10H5zM8 11V8a4 4 0 0 1 8 0v3',
  pin: 'M12 21c-4-4-7-7.500-7-11a7 7 0 0 1 14 0c0 3.500-3 7-7 11zM12 12.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  home: 'M4 11l8-7 8 7v9H4zM10 20v-6h4v6',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l2 1H4zM10 21h4',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-5 4-7 8-7s7 2 8 7',
  chevron: 'M9 5l7 7-7 7',
} as const

export type LineIconName = keyof typeof PATHS

export function LineIcon({ name }: { name: LineIconName }) {
  return (
    <svg className={`line-icon line-icon-${name}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  )
}
