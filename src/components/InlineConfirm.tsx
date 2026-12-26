export function InlineConfirm({
  message,
  tone = 'ok',
}: {
  message: string
  tone?: 'ok' | 'error' | 'working'
}) {
  if (!message) return null
  return (
    <p className={`inline-confirm inline-confirm-${tone}`} role="status" data-inline-confirm="true">
      {message}
    </p>
  )
}
