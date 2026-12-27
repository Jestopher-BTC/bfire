export interface CalendarReminderInput {
  tradeId: string
  title: string
  deadline: number
  url: string
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatIcsUtc(unix: number): string {
  const date = new Date(unix * 1000)
  return `${date.getUTCFullYear()}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}${pad2(date.getUTCMinutes())}${pad2(date.getUTCSeconds())}Z`
}

export function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;')
}

function foldIcsLine(line: string): string {
  if (line.length <= 75) return line
  const parts = [line.slice(0, 75)]
  let rest = line.slice(75)
  while (rest.length > 74) {
    parts.push(` ${rest.slice(0, 74)}`)
    rest = rest.slice(74)
  }
  if (rest) parts.push(` ${rest}`)
  return parts.join('\r\n')
}

export function buildDeadlineIcs(input: CalendarReminderInput, now = Math.floor(Date.now() / 1000)): string {
  const stamp = formatIcsUtc(now)
  const start = formatIcsUtc(input.deadline)
  const end = formatIcsUtc(input.deadline + 15 * 60)
  const summary = escapeIcsText(`BFire deadline: ${input.title}`)
  const description = escapeIcsText(
    `Finish the trade or agree on a refund before this time. After it, both people lose what they locked.\n${input.url}`,
  )
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BFire//Trade Deadline//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${escapeIcsText(input.tradeId)}@bfire.org`,
    `DTSTAMP:${stamp}`,
    `DTSTART:${start}`,
    `DTEND:${end}`,
    `SUMMARY:${summary}`,
    `DESCRIPTION:${description}`,
    `URL:${escapeIcsText(input.url)}`,
    'BEGIN:VALARM',
    'TRIGGER:-PT24H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`24 hours left for ${input.title}`)}`,
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-PT6H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escapeIcsText(`6 hours left for ${input.title}`)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`
}

export function downloadDeadlineIcs(input: CalendarReminderInput): void {
  const blob = new Blob([buildDeadlineIcs(input)], { type: 'text/calendar;charset=utf-8' })
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  link.download = `bfire-${input.tradeId.replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || 'trade'}-deadline.ics`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(href)
}
