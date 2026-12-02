import { Monitor } from 'lucide-react'
import { useState } from 'react'
import { Button } from '../components/ui'
import { api } from '../lib/api'
import { chatPath } from '../lib/route'
import { errorText, useApp } from '../store'

/** The desktop app asked to be signed in: hand it a device token on its loopback address. */
export function DesktopAuthorize({ port, state }: { port: number; state: string }) {
  const email = useApp((s) => s.account?.user.email)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  const authorize = async () => {
    setBusy(true)
    setError('')
    try {
      const r = await api<{ token: string }>('POST', '/account/device-token', {
        name: navigator.userAgent.includes('Windows')
          ? 'Windows 桌面端'
          : navigator.userAgent.includes('Mac')
            ? 'Mac 桌面端'
            : '桌面端',
      })
      setDone(true)
      // The token goes to the app on this computer only.
      location.href = `http://127.0.0.1:${port}/callback?token=${encodeURIComponent(r.token)}&state=${encodeURIComponent(state)}`
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 text-center">
        <Monitor className="mx-auto size-10 text-accent" />
        <h1 className="text-xl font-semibold">授权 AnyDot 桌面端</h1>
        <p className="text-sm text-fg-soft">
          桌面端请求使用你的账号（{email}
          ）：登录后可以用账号里的点数调用默认服务商。你的对话和文件仍保存在那台电脑上，不会上传。
        </p>
        {error && <p className="text-sm text-red-600">{error}</p>}
        {done ? (
          <p className="text-sm text-fg-soft">已授权，请回到桌面端。可以关闭这个页面。</p>
        ) : (
          <div className="flex justify-center gap-2">
            <Button variant="primary" loading={busy} onClick={() => void authorize()}>
              授权登录
            </Button>
            <Button onClick={() => (location.hash = chatPath(null))}>取消</Button>
          </div>
        )}
      </div>
    </div>
  )
}
