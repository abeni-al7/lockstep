import { useState } from 'react'
import { Check, Copy as CopyIcon } from 'lucide-react'

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      className="button copy"
      onClick={async () => {
        await navigator.clipboard.writeText(text)
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
    >
      {done ? <Check size={13} aria-hidden /> : <CopyIcon size={13} aria-hidden />}
      {done ? 'Copied' : label}
    </button>
  )
}
