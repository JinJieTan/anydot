import { isImeKey } from './lib/keyboard'
import { FolderOpen } from 'lucide-react'
import clsx from 'clsx'
import {
  Archive,
  ArchiveRestore,
  ImageIcon,
  Menu,
  MessageSquarePlus,
  Monitor,
  Moon,
  MoreHorizontal,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Search,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoveConversation } from './components/MoveConversation'
import { AccountButton, AccountDialog } from './components/Account'
import { AuthCard } from './components/Auth'
import { Button, Modal, Toasts } from './components/ui'
import { UpgradeDialog } from './components/Upgrade'
import { api, type Conversation } from './lib/api'
import { chatPath, focusMessage, useRoute } from './lib/route'
import { errorText, useApp } from './store'
import { SharedChat } from './views/Share'
import { ProjectsView } from './views/ProjectsView'
import { ChatView } from './views/ChatView'
import { DesktopAuthorize } from './views/DesktopAuthorize'
import { ImagesView } from './views/ImagesView'

type Theme = 'light' | 'dark' | null

/** System → light → dark → system. `null` follows the OS. */
function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const t = localStorage.getItem('anydot.theme')
    return t === 'light' || t === 'dark' ? t : null
  })
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme
    else delete document.documentElement.dataset.theme
  }, [theme])
  const toggle = () => {
    const next: Theme = theme === null ? 'light' : theme === 'light' ? 'dark' : null
    if (next) localStorage.setItem('anydot.theme', next)
    else localStorage.removeItem('anydot.theme')
    setTheme(next)
  }
  return { theme, toggle }
}

const THEME_LABEL = { light: '浅色', dark: '深色', system: '跟随系统' } as const

export function App() {
  const account = useApp((s) => s.account)
  const config = useApp((s) => s.config)
  const accountReadFailed = useApp((s) => s.accountReadFailed)
  const configLoaded = useApp((s) => s.configLoaded)
  const loadConfig = useApp((s) => s.loadConfig)
  const refreshAccount = useApp((s) => s.refreshAccount)
  const loadModels = useApp((s) => s.loadModels)
  const loadConversations = useApp((s) => s.loadConversations)
  const notify = useApp((s) => s.notify)
  const conversations = useApp((s) => s.conversations)
  const collapsed = useApp((s) => s.sidebarCollapsed)
  const drawerOpen = useApp((s) => s.sidebarOpen)
  const mobile = useIsMobile()
  const route = useRoute()

  // The tab says which conversation it holds.
  useEffect(() => {
    const t =
      route.name === 'chat' && route.id
        ? conversations.find((c) => c.id === route.id)?.title
        : route.name === 'images'
          ? '生图'
          : ''
    document.title = t ? `${t} - AnyDot` : 'AnyDot'
  }, [route, conversations])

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

  const signedIn = account?.user.id
  useEffect(() => {
    if (!signedIn) return
    void loadModels()
    void loadConversations()
  }, [signedIn, loadModels, loadConversations])

  let body
  if (route.name === 'shared') body = <SharedChat key={route.token} token={route.token} />
  else if (account === undefined && accountReadFailed)
    body = (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
        <p role="alert">暂时无法连接账号服务，请检查网络后重试。</p>
        <button
          type="button"
          className="min-h-11 rounded-lg bg-muted px-4"
          onClick={() => {
            void loadConfig()
            void refreshAccount()
          }}
        >
          重新连接
        </button>
      </div>
    )
  else if (account === undefined || !configLoaded)
    body = (
      <div className="flex h-full items-center justify-center">
        <img src="logo-mark.svg" alt="" className="pulse-soft size-10" />
      </div>
    )
  else if (!account) body = <AuthCard config={config} />
  else if (route.name === 'desktop')
    body = <DesktopAuthorize port={route.port} state={route.state} />
  else
    body = (
      <div key={account.user.id} className="flex h-full">
        <Sidebar route={route} />
        <main
          inert={mobile && drawerOpen}
          className={clsx('min-w-0 flex-1', collapsed && 'md:[--top-pad:3.5rem]')}
        >
          {route.name === 'projects' ? (
            <ProjectsView />
          ) : route.name === 'images' ? (
            <ImagesView />
          ) : (
            <ChatView
              key={route.name === 'chat' && route.temporary ? 'temporary' : 'normal'}
              temporary={route.name === 'chat' && !!route.temporary}
              id={route.name === 'chat' ? route.id : null}
              messageId={route.name === 'chat' ? route.messageId : undefined}
            />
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

function useIsMobile() {
  const [mobile, setMobile] = useState(() => matchMedia('(max-width: 767px)').matches)
  useEffect(() => {
    const mq = matchMedia('(max-width: 767px)')
    const on = () => setMobile(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return mobile
}

const DAY = 86_400_000

/** Pinned first, then by how long ago; the list arrives sorted already. */
function groupConversations(list: Conversation[]) {
  const startOfToday = new Date().setHours(0, 0, 0, 0)
  const buckets: [string, Conversation[]][] = [
    ['置顶', []],
    ['今天', []],
    ['昨天', []],
    ['过去 7 天', []],
    ['过去 30 天', []],
    ['更早', []],
  ]
  for (const c of list) {
    const age = startOfToday - c.updatedAt
    const i = c.pinned
      ? 0
      : age < 0
        ? 1
        : age < DAY
          ? 2
          : age < 7 * DAY
            ? 3
            : age < 30 * DAY
              ? 4
              : 5
    buckets[i]![1].push(c)
  }
  return buckets.filter(([, items]) => items.length)
}

function Sidebar({ route }: { route: ReturnType<typeof useRoute> }) {
  const conversations = useApp((s) => s.conversations)
  const historyStatus = useApp((s) => s.historyStatus)
  const loadConversations = useApp((s) => s.loadConversations)
  const open = useApp((s) => s.sidebarOpen)
  const setOpen = useApp((s) => s.setSidebar)
  const collapsed = useApp((s) => s.sidebarCollapsed)
  const setCollapsed = useApp((s) => s.setSidebarCollapsed)
  const focusComposer = useApp((s) => s.focusComposer)
  const [account, setAccountOpen] = useState(false)
  const { theme, toggle } = useTheme()
  const [query, setQuery] = useState('')
  const [archive, setArchive] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const aside = useRef<HTMLElement>(null)
  const menuButton = useRef<HTMLButtonElement>(null)
  const mobile = useIsMobile()

  // Navigating closes the drawer on phones.
  useEffect(() => setOpen(false), [route, setOpen])

  // The drawer is a dialog of sorts: Esc closes it, focus moves in and comes back out.
  useEffect(() => {
    if (!open) return
    if (!mobile) {
      setOpen(false)
      return
    }
    const drawer = aside.current
    drawer?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return
      if (!drawer || document.querySelector('dialog[open]')) return
      if (e.key === 'Escape') setOpen(false)
      if (e.key !== 'Tab' || !drawer.contains(document.activeElement)) return
      const controls = [
        ...drawer.querySelectorAll<HTMLElement>(
          'a[href],button:not(:disabled),input:not(:disabled)',
        ),
      ].filter((el) => el.tabIndex >= 0 && el.getClientRects().length)
      const first = controls[0]
      const last = controls.at(-1)
      const focused = document.activeElement
      if (e.shiftKey && (focused === first || focused === drawer)) {
        e.preventDefault()
        last?.focus()
      } else if (!e.shiftKey && focused === last) {
        e.preventDefault()
        first?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    const button = menuButton.current
    return () => {
      window.removeEventListener('keydown', onKey)
      button?.focus()
    }
  }, [mobile, open, setOpen])

  // Shortcuts: ⌘/Ctrl+K searches, ⌘/Ctrl+Shift+O starts a new chat.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return
      if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector('dialog[open]')) return
      const k = e.key.toLowerCase()
      if (k === 'k' && !e.shiftKey) {
        e.preventDefault()
        setCollapsed(false)
        if (matchMedia('(max-width: 767px)').matches) setOpen(true)
        setTimeout(() => search.current?.select(), 0)
      } else if (k === 'o' && e.shiftKey) {
        e.preventDefault()
        location.hash = chatPath(null)
        focusComposer()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focusComposer, setCollapsed, setOpen])

  const q = query.trim()
  const [result, setResult] = useState<{
    query: string
    items: Conversation[]
    error?: string
  } | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setResult(null)
    if (!q) return
    const ctl = new AbortController()
    const timer = setTimeout(() => {
      void api<{ conversations: Conversation[] }>(
        'GET',
        `/web/conversations?q=${encodeURIComponent(q)}`,
        undefined,
        ctl.signal,
      )
        .then(({ conversations: items }) => {
          if (!ctl.signal.aborted) setResult({ query: q, items })
        })
        .catch((err: unknown) => {
          if (!ctl.signal.aborted) setResult({ query: q, items: [], error: errorText(err) })
        })
    }, 180)
    return () => {
      clearTimeout(timer)
      ctl.abort()
    }
  }, [q, attempt, conversations])
  const found = result?.query === q ? result : null
  const groups = useMemo(
    () =>
      groupConversations(
        q ? (found?.items ?? []) : conversations.filter((c) => !!c.archived === archive),
      ),
    [q, found, conversations, archive],
  )

  const activeId = route.name === 'chat' ? route.id : null
  const themeName = theme ?? 'system'
  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor
  return (
    <>
      <button
        ref={menuButton}
        inert={mobile && open}
        aria-controls="history-sidebar"
        aria-expanded={mobile ? open : !collapsed}
        type="button"
        aria-label={mobile ? '菜单' : '展开侧栏'}
        title={mobile ? undefined : '展开侧栏'}
        onClick={() => (mobile ? setOpen(true) : setCollapsed(false))}
        className={clsx(
          'fixed left-2 top-2 z-20 rounded-lg p-2 text-fg-soft hover:bg-muted',
          !collapsed && 'md:hidden',
        )}
      >
        <Menu className="size-5" />
      </button>
      {open && (
        <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setOpen(false)} />
      )}
      <aside
        ref={aside}
        id="history-sidebar"
        role={mobile && open ? 'dialog' : undefined}
        aria-modal={mobile && open ? true : undefined}
        aria-label="会话导航"
        tabIndex={-1}
        // Offscreen on phones: out of the tab order too.
        inert={mobile && !open}
        className={clsx(
          'z-40 flex w-64 shrink-0 flex-col border-r border-line bg-canvas outline-none max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:transition-transform',
          open ? 'max-md:translate-x-0' : 'max-md:-translate-x-full',
          collapsed && 'md:hidden',
        )}
      >
        <div className="flex h-12 items-center gap-2 px-4">
          <img src="logo-mark.svg" alt="" className="size-6" />
          <span className="flex-1 font-semibold">AnyDot</span>
          <button
            type="button"
            aria-label="收起侧栏"
            title="收起侧栏"
            onClick={() => setCollapsed(true)}
            className="rounded-lg p-1.5 text-fg-faint hover:bg-muted hover:text-fg max-md:hidden"
          >
            <PanelLeftClose className="size-4" />
          </button>
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setOpen(false)}
            className="rounded-lg p-1.5 text-fg-faint hover:bg-muted hover:text-fg md:hidden"
          >
            <X className="size-4" />
          </button>
        </div>
        <nav className="space-y-0.5 px-2 pb-2">
          <a
            href={chatPath(null)}
            onClick={() => {
              setOpen(false)
              focusComposer()
            }}
            title="新对话 (Ctrl/⌘+Shift+O)"
            className="flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm hover:bg-muted"
          >
            <MessageSquarePlus className="size-4" />
            新对话
          </a>
          <a
            className="flex h-9 items-center gap-2 rounded-lg px-2.5 text-sm hover:bg-muted"
            href="#/projects"
          >
            <FolderOpen className="size-4" />
            项目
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
        <div className="px-2 pb-1">
          <label className="relative block">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-faint" />
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return
                if (e.key === 'Escape') {
                  setQuery('')
                  e.currentTarget.blur()
                }
              }}
              maxLength={256}
              placeholder="搜索标题或聊天内容"
              aria-label="搜索对话"
              title="搜索 (Ctrl/⌘+K)"
              className="h-11 text-base md:h-8 md:text-sm w-full rounded-lg border border-transparent bg-muted pl-8 pr-7 outline-none placeholder:text-fg-faint focus:border-line-strong"
            />
            {query && (
              <button
                type="button"
                aria-label="清除搜索"
                onClick={() => {
                  setQuery('')
                  search.current?.focus()
                }}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-fg-faint hover:text-fg"
              >
                <X className="size-3" />
              </button>
            )}
          </label>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          <button
            type="button"
            aria-pressed={archive}
            onClick={() => {
              setArchive(!archive)
              setQuery('')
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-fg-soft hover:bg-muted"
          >
            <Archive className="size-4" />
            {archive ? '返回聊天记录' : '已归档'}
          </button>
          {groups.map(([label, items]) => (
            <section key={label}>
              <h3 className="px-2.5 pb-1 pt-3 text-xs font-normal text-fg-faint">{label}</h3>
              <div className="space-y-0.5">
                {items.map((c) => (
                  <ConversationRow key={c.id} c={c} active={c.id === activeId} />
                ))}
              </div>
            </section>
          ))}
          {!q && historyStatus === 'error' && (
            <div role="alert" className="px-2.5 py-2 text-sm">
              无法加载对话列表。
              <button
                type="button"
                className="min-h-11 px-2 underline"
                onClick={() => void loadConversations()}
              >
                重试加载列表
              </button>
            </div>
          )}
          {!q && historyStatus === 'loading' && groups.length === 0 && (
            <p role="status" className="px-2.5 py-3 text-xs text-fg-faint">
              正在加载对话…
            </p>
          )}
          {!q && historyStatus === 'ready' && groups.length === 0 && (
            <p className="px-2.5 py-3 text-xs text-fg-faint">
              {archive ? '没有已归档的对话' : '还没有对话'}
            </p>
          )}
          {q && !found && (
            <p role="status" className="p-2.5 text-xs text-fg-soft">
              搜索中…
            </p>
          )}
          {found?.error && (
            <p role="alert" className="p-2.5 text-sm text-fg-soft">
              {found.error}{' '}
              <button className="underline" onClick={() => setAttempt((a) => a + 1)}>
                重试
              </button>
            </p>
          )}
          {q && found && !found.error && groups.length === 0 && (
            <p className="px-2.5 py-3 text-xs text-fg-faint">没有匹配的对话</p>
          )}
        </div>
        <div className="space-y-0.5 border-t border-line p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <AccountButton onOpen={() => setAccountOpen(true)} />
          {/* The "关于 AnyDot" link (/about/) is hidden for now. */}
          <div className="flex items-center justify-end px-1 text-xs text-fg-faint">
            <button
              type="button"
              onClick={toggle}
              aria-label={`主题：${THEME_LABEL[themeName]}，点击切换`}
              title={`主题：${THEME_LABEL[themeName]}`}
              className="rounded p-1.5 hover:bg-muted hover:text-fg"
            >
              <ThemeIcon className="size-4" />
            </button>
          </div>
        </div>
      </aside>
      {account && <AccountDialog onClose={() => setAccountOpen(false)} />}
    </>
  )
}

function ConversationRow({ c, active }: { c: Conversation; active: boolean }) {
  const closeDrawer = useApp((s) => s.setSidebar)
  const upsert = useApp((s) => s.upsertConversation)
  const remove = useApp((s) => s.removeConversation)
  const notify = useApp((s) => s.notify)
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const [moving, setMoving] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  const patch = async (body: Partial<Pick<Conversation, 'title' | 'pinned' | 'archived'>>) => {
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

  const destroy = async () => {
    setBusy(true)
    try {
      await api('DELETE', `/web/conversations/${c.id}`)
      remove(c.id)
      if (active) location.hash = chatPath(null)
    } catch (err) {
      notify(errorText(err), true)
      setBusy(false)
      setConfirming(false)
    }
  }

  return (
    <div
      className={clsx(
        'group relative flex h-11 md:h-9 items-center rounded-lg pr-1 text-sm hover:bg-muted',
        c.match && 'min-h-14',
        (active || menu) && 'bg-muted',
        active && 'font-medium',
      )}
    >
      {renaming ? (
        <RenameInput
          initial={c.title}
          onDone={(t) => {
            setRenaming(false)
            if (t && t !== c.title) void patch({ title: t })
          }}
        />
      ) : (
        <a
          href={chatPath(c.id) + (c.match ? `/message/${c.match.messageId}` : '')}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
            closeDrawer(false)
            const hit = c.match
            if (hit && location.hash === event.currentTarget.hash) {
              event.preventDefault()
              requestAnimationFrame(() => focusMessage(hit.messageId))
            }
          }}
          title={c.title || '新对话'}
          className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch px-2.5"
        >
          {c.archived && <Archive aria-label="已归档" className="size-3 shrink-0 text-fg-faint" />}
          {c.pinned && <Pin className="size-3 shrink-0 text-fg-faint" />}
          <span className="min-w-0">
            <span className="block truncate">{c.title || '新对话'}</span>
            {c.match && (
              <span className="block truncate text-xs font-normal text-fg-soft">
                {c.match.excerpt}
              </span>
            )}
          </span>
        </a>
      )}
      {!renaming && (
        <button
          type="button"
          ref={menuTrigger}
          aria-label="更多操作"
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setMenu(menu ? null : { x: r.right, y: r.bottom })
          }}
          className={clsx(
            'grid size-11 place-items-center shrink-0 rounded p-1 md:size-auto text-fg-faint hover:text-fg focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100',
            menu && 'opacity-100 md:opacity-100',
          )}
        >
          <MoreHorizontal className="size-4" />
        </button>
      )}
      {menu && (
        <RowMenu
          at={menu}
          restoreFocus={() => menuTrigger.current?.focus()}
          onClose={() => setMenu(null)}
          items={[
            {
              label: c.pinned ? '取消置顶' : '置顶',
              icon: c.pinned ? PinOff : Pin,
              run: () => void patch({ pinned: !c.pinned }),
            },
            {
              label: c.archived ? '取消归档' : '归档',
              icon: c.archived ? ArchiveRestore : Archive,
              run: () => void patch({ archived: !c.archived }),
            },
            { label: '移动到项目', icon: FolderOpen, run: () => setMoving(true) },
            { label: '重命名', icon: Pencil, run: () => setRenaming(true) },
            { label: '删除', icon: Trash2, danger: true, run: () => setConfirming(true) },
          ]}
        />
      )}
      {moving && (
        <MoveConversation
          conversation={c}
          close={() => {
            setMoving(false)
            menuTrigger.current?.focus()
          }}
        />
      )}
      {confirming &&
        createPortal(
          <Modal title="删除对话" onClose={() => !busy && setConfirming(false)}>
            <div className="space-y-4 p-5">
              <p className="text-sm text-fg-soft">
                确定删除「<span className="font-medium text-fg">{c.title || '新对话'}</span>
                」吗？删除后无法恢复。
              </p>
              <div className="flex justify-end gap-2">
                <Button onClick={() => setConfirming(false)} disabled={busy}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  className="bg-red-600 hover:bg-red-700"
                  loading={busy}
                  onClick={() => void destroy()}
                >
                  删除
                </Button>
              </div>
            </div>
          </Modal>,
          document.body,
        )}
    </div>
  )
}

function RenameInput({ initial, onDone }: { initial: string; onDone: (title: string) => void }) {
  const [value, setValue] = useState(initial)
  const done = useRef(false)
  const finish = (save: boolean) => {
    if (done.current) return
    done.current = true
    onDone(save ? value.trim() : '')
  }
  return (
    <input
      autoFocus
      value={value}
      maxLength={80}
      aria-label="对话标题"
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (isImeKey(e.nativeEvent)) return
        if (e.key === 'Enter') finish(true)
        else if (e.key === 'Escape') finish(false)
      }}
      className="mx-1 h-7 min-w-0 flex-1 rounded-md border border-line-strong bg-surface px-2 text-sm outline-none focus:border-accent"
    />
  )
}

interface MenuItem {
  label: string
  icon: typeof Pin
  danger?: boolean
  run: () => void
}

/** A small menu next to a button; rendered on <body> because the drawer is transformed. */
function RowMenu({
  at,
  restoreFocus,
  items,
  onClose,
}: {
  restoreFocus: () => void
  at: { x: number; y: number }
  items: MenuItem[]
  onClose: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    box.current?.querySelector('button')?.focus()
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose()
    }
    document.addEventListener('pointerdown', away)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('pointerdown', away)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])
  const width = 160
  const left = Math.max(8, Math.min(at.x - width, innerWidth - width - 8))
  const rowHeight = innerWidth < 768 ? 44 : 36
  const top = Math.max(8, Math.min(at.y + 4, innerHeight - items.length * rowHeight - 16))
  return createPortal(
    <div
      ref={box}
      role="menu"
      style={{ left, top, width }}
      className="fixed z-50 rounded-xl border border-line bg-surface p-1 shadow-xl"
      onKeyDown={(e) => {
        const b = [...(box.current?.querySelectorAll('button') ?? [])]
        const i = b.indexOf(document.activeElement as HTMLButtonElement)
        if (e.key === 'Escape') {
          e.stopPropagation()
          onClose()
          restoreFocus()
        } else if (e.key === 'ArrowDown') b[(i + 1) % b.length]?.focus()
        else if (e.key === 'ArrowUp') b[(i - 1 + b.length) % b.length]?.focus()
        else return
        e.preventDefault()
      }}
    >
      {items.map(({ label, icon: Icon, danger, run }) => (
        <button
          key={label}
          type="button"
          role="menuitem"
          onClick={() => {
            onClose()
            run()
          }}
          className={clsx(
            'flex h-11 md:h-9 w-full items-center gap-2 rounded-lg px-2.5 text-sm outline-none hover:bg-muted focus-visible:bg-muted',
            danger && 'text-red-600',
          )}
        >
          <Icon className="size-4" />
          {label}
        </button>
      ))}
    </div>,
    document.body,
  )
}
