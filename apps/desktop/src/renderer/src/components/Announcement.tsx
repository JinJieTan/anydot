import { Megaphone, X } from 'lucide-react'
import { useState } from 'react'
import { useClientConfig } from '../lib/client-config'

const DISMISSED_KEY = 'anydot.dismissedAnnouncement'

/** The admin page's announcement, until the user closes it; a new text shows again. */
export function Announcement() {
  const text = useClientConfig((s) => s.announcement)
  const [dismissed, setDismissed] = useState(() => localStorage.getItem(DISMISSED_KEY))
  if (!text || dismissed === text) return null
  return (
    <div className="flex items-start gap-2 border-b border-accent/30 bg-accent/10 px-4 py-1.5 text-xs text-fg">
      <Megaphone className="mt-0.5 size-3.5 shrink-0 text-accent" />
      <span className="flex-1 whitespace-pre-wrap">{text}</span>
      <button
        type="button"
        aria-label="关闭公告"
        className="rounded p-0.5 text-fg-soft hover:bg-accent/15 hover:text-fg"
        onClick={() => {
          localStorage.setItem(DISMISSED_KEY, text)
          setDismissed(text)
        }}
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
