import clsx from 'clsx'
import {
  ImageIcon,
  Menu,
  MessageSquarePlus,
  Moon,
  Pencil,
  Pin,
  PinOff,
  Sun,
  Trash2,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { AccountButton, AccountDialog } from './components/Account'
import { AuthCard } from './components/Auth'
import { Toasts } from './components/ui'
import { UpgradeDialog } from './components/Upgrade'
import { api, type Conversation } from './lib/api'
import { chatPath, useRoute } from './lib/route'
import { errorText, useApp } from './store'
import { ChatView } from './views/ChatView'
import { DesktopAuthorize } from './views/DesktopAuthorize'
import { ImagesView } from './views/ImagesView'

function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark' | null>(
    () => (localStorage.getItem('anydot.theme') as 'light' | 'dark' | null) ?? null,
  )
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])
  const dark = theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
  const toggle = () => {
    const next = dark ? 'light' : 'dark'
    localStorage.setItem('anydot.theme', next)
    setTheme(next)
  }
  return { dark, toggle }
}

export function App() {
  const account = useApp((s) => s.account)
  const config = useApp((s) => s.config)
  const configLoaded = useApp((s) => s.configLoaded)
  const loadConfig = useApp((s) => s.loadConfig)
  const refreshAccount = useApp((s) => s.refreshAccount)
  const loadModels = useApp((s) => s.loadModels)
  const loadConversations = useApp((s) => s.loadConversations)
  const notify = useApp((s) => s.notify)
  const route = useRoute()

  useEffect(() => {
    void loadConfig()
    void refreshAccount().then((a) => {
      // Back from Google or Stripe: say what happened and clean the address.
      const p = new URLSearchParams(location.search)
      const err = p.get('login_error')
      if (err) notify(err, true)
      else if (p.get('login') === 'ok') notify('已登录')
      else if (p.get('billing') === 'success') {
        notify('支付完成，正在确认…')
        let tries = 0
        const before = a?.payments[0]?.id
        const tick = () =>
          void refreshAccount().then((d) => {
            if (d && d.payments[0]?.id !== before && d.payments[0]?.status === 'paid')
              notify(`已开通：${d.entitlement.plan?.name ?? '会员'}`)
            else if (++tries < 15) setTimeout(tick, 2000)
            else notify('支付结果还在确认中，稍后刷新看看；如已扣款未到账请联系客服', true)
          })
        tick()
      }
      if (p.size) history.replaceState(null, '', `${location.pathname}${location.hash}`)
    })
  }, [loadConfig, refreshAccount, notify])

  const signedIn = !!account
  useEffect(() => {
    if (!signedIn) return
    void loadModels()
    void loadConversations()
  }, [signedIn, loadModels, loadConversations])

  let body
  if (account === undefined || !configLoaded) body = <div className="h-full" />
  else if (!account) body = <AuthCard config={config} />
  else if (route.name === 'desktop')
    body = <DesktopAuthorize port={route.port} state={route.state} />
  else
    body = (
      <div className="flex h-full">
        <Sidebar route={route} />
        <main className="min-w-0 flex-1">
          {route.name === 'images' ? (
            <ImagesView />
          ) : (
            <ChatView id={route.name === 'chat' ? route.id : null} />
          )}
        </main>
      </div>
    )
  return (
    <>
      {body}
      <UpgradeRoot />
      <Toasts />
    </>
  )
}

function UpgradeRoot() {
  const open = useApp((s) => s.upgradeOpen)
  const close = useApp((s) => s.setUpgradeOpen)
  const account = useApp((s) => s.account)
  if (!open || !account) return null
  return <UpgradeDialog onClose={() => close(false)} />
}

function Sidebar({ route }: { route: ReturnType<typeof useRoute> }) {
  const conversations = useApp((s) => s.conversations)
  const open = useApp((s) => s.sidebarOpen)
  const setOpen = useApp((s) => s.setSidebar)
  const [account, setAccountOpen] = useState(false)
  const { dark, toggle } = useTheme()

  // Navigating closes the drawer on phones.
  useEffect(() => setOpen(false), [route, setOpen])

  const activeId = route.name === 'chat' ? route.id : null
  return (
    <>
      <button
        type="button"
        aria-label="菜单"
        onClick={() => setOpen(true)}
        className="fixed left-2 top-2 z-20 rounded-lg p-2 text-fg-soft hover:bg-muted md:hidden"
      >
        <Menu className="size-5" />
      </button>
      {open && (
        <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setOpen(false)} />
      )}
      <aside
        className={clsx(
          'z-40 flex w-64 shrink-0 flex-col border-r border-line bg-canvas max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:transition-transform',
          open ? 'max-md:translate-x-0' : 'max-md:-translate-x-full',
        )}
      >
        <div className="flex h-12 items-center gap-2 px-4">
          <img src="logo-mark.svg" alt="" className="size-6" />
          <span className="font-semibold">AnyDot</span>
        </div>
        <nav className="space-y-0.5 px-2 pb-2">
          <a
            href={chatPath(null)}
            className="flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm hover:bg-muted"
          >
            <MessageSquarePlus className="size-4" />
            新对话
          </a>
          <a
            href="#/images"
            className={clsx(
              'flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm hover:bg-muted',
              route.name === 'images' && 'bg-muted font-medium',
            )}
          >
            <ImageIcon className="size-4" />
            生图
          </a>
        </nav>
        <div className="px-4 pb-1 pt-2 text-xs text-fg-faint">对话</div>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2">
          {conversations.map((c) => (
            <ConversationRow key={c.id} c={c} active={c.id === activeId} />
          ))}
          {conversations.length === 0 && (
            <p className="px-2.5 py-2 text-xs text-fg-faint">还没有对话</p>
          )}
        </div>
        <div className="space-y-0.5 border-t border-line p-2">
          <AccountButton onOpen={() => setAccountOpen(true)} />
          <div className="flex items-center justify-between px-1 text-xs text-fg-faint">
            <a href="/about/" className="rounded px-1.5 py-1 hover:bg-muted hover:text-fg">
              关于 AnyDot
            </a>
            <button
              type="button"
              onClick={toggle}
              aria-label="切换深浅色"
              className="rounded p-1.5 hover:bg-muted hover:text-fg"
            >
              {dark ? <Sun className="size-4" /> : <Moon className="size-4" />}
            </button>
          </div>
        </div>
      </aside>
      {account && <AccountDialog onClose={() => setAccountOpen(false)} />}
    </>
  )
}

function ConversationRow({ c, active }: { c: Conversation; active: boolean }) {
  const upsert = useApp((s) => s.upsertConversation)
  const remove = useApp((s) => s.removeConversation)
  const notify = useApp((s) => s.notify)

  const patch = async (body: Partial<Pick<Conversation, 'title' | 'pinned'>>) => {
    try {
      const r = await api<{ conversation: Conversation }>(
        'PATCH',
        `/web/conversations/${c.id}`,
        body,
      )
      upsert({ ...r.conversation, updatedAt: c.updatedAt })
    } catch (err) {
      notify(errorText(err), true)
    }
  }

  return (
    <div
      className={clsx(
        'group flex h-9 items-center rounded-lg pr-1 text-sm hover:bg-muted',
        active && 'bg-muted font-medium',
      )}
    >
      <a href={chatPath(c.id)} className="flex min-w-0 flex-1 items-center gap-1.5 px-2.5">
        {c.pinned && <Pin className="size-3 shrink-0 text-fg-faint" />}
        <span className="truncate">{c.title || '新对话'}</span>
      </a>
      <div className="hidden shrink-0 items-center group-hover:flex max-md:flex">
        <button
          type="button"
          title={c.pinned ? '取消置顶' : '置顶'}
          onClick={() => void patch({ pinned: !c.pinned })}
          className="rounded p-1 text-fg-faint hover:text-fg"
        >
          {c.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </button>
        <button
          type="button"
          title="重命名"
          onClick={() => {
            const t = window.prompt('对话标题', c.title)
            if (t?.trim()) void patch({ title: t.trim() })
          }}
          className="rounded p-1 text-fg-faint hover:text-fg"
        >
          <Pencil className="size-3.5" />
        </button>
        <button
          type="button"
          title="删除"
          onClick={async () => {
            if (!window.confirm(`删除对话「${c.title || '新对话'}」？`)) return
            try {
              await api('DELETE', `/web/conversations/${c.id}`)
              remove(c.id)
              if (active) location.hash = chatPath(null)
            } catch (err) {
              notify(errorText(err), true)
            }
          }}
          className="rounded p-1 text-fg-faint hover:text-red-600"
        >
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
