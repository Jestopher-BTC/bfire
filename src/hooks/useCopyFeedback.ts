import { useState } from 'react'
import { useActionFeedback } from '../state/ActionFeedback'

export function useCopyFeedback() {
  const { notify } = useActionFeedback()
  const [copied, setCopied] = useState(false)

  async function copy(value: string, okMessage = 'Copied ✓') {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      notify(okMessage)
      window.setTimeout(() => setCopied(false), 2200)
      return true
    } catch {
      setCopied(false)
      notify('Could not copy. Copy it yourself.', 'error')
      return false
    }
  }

  return { copied, copy }
}
