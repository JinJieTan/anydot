import { Info } from 'lucide-react'

/** Web only: the product page (anydot.app/about/), next to the app it introduces. */
export function AboutLink() {
  return (
    <a
      href={`${import.meta.env.BASE_URL}about/`}
      title="关于 AnyDot：下载桌面端、功能介绍"
      className="no-drag flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs text-fg-soft hover:bg-muted hover:text-fg"
    >
      <Info className="size-3.5" />
      {/* Narrow screens keep just the icon so the title has room. */}
      <span className="max-sm:sr-only">关于</span>
    </a>
  )
}
