import { Mic, MicOff, Volume2, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useApp } from '../store'
import { Button, Modal } from './ui'

interface Recognition {
  lang: string
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
const browser = window as Window & {
  SpeechRecognition?: new () => Recognition
  webkitSpeechRecognition?: new () => Recognition
}
export function Dictate({ onText }: { onText: (text: string) => void }) {
  const [active, setActive] = useState(false)
  const recognition = useRef<Recognition | null>(null)
  const notify = useApp((s) => s.notify)
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  useEffect(() => {
    const abort = () => {
      const r = recognition.current
      if (!r) return
      recognition.current = null
      r.onresult = null
      r.onerror = null
      r.onend = null
      r.abort()
    }
    const pause = () => {
      abort()
      setActive(false)
    }
    const hidden = () => {
      if (document.hidden) pause()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', pause)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', pause)
      abort()
    }
  }, [])
  if (!Engine) return null
  const toggle = () => {
    if (active) {
      recognition.current?.stop()
      return
    }
    const r = new Engine()
    recognition.current = r
    r.lang = document.documentElement.lang || navigator.language
    r.onresult = (e) => {
      const text = Array.from(e.results, (row) => row[0]?.transcript ?? '')
        .join('')
        .trim()
      if (text) onText(text)
    }
    r.onerror = (e) => {
      if (e.error !== 'aborted')
        notify(
          e.error === 'not-allowed'
            ? '请允许浏览器使用麦克风'
            : e.error === 'no-speech'
              ? '没有听到声音，请重试'
              : '语音识别暂时不可用',
          true,
        )
    }
    r.onend = () => {
      if (recognition.current !== r) return
      recognition.current = null
      setActive(false)
    }
    try {
      r.start()
      setActive(true)
    } catch {
      recognition.current = null
      notify('麦克风启动失败', true)
    }
  }
  return (
    <button
      type="button"
      title={active ? '结束听写' : '语音输入'}
      aria-label={active ? '结束听写' : '语音输入'}
      aria-pressed={active}
      onClick={toggle}
      className="rounded-lg p-2 text-fg-soft hover:bg-muted"
    >
      {active ? <MicOff className="size-4 text-accent" /> : <Mic className="size-4" />}
    </button>
  )
}

const voiceKey = 'anydot.speech.voice'
let sessionVoice = ''

function preferredVoice() {
  try {
    return localStorage.getItem(voiceKey) ?? sessionVoice
  } catch {
    return sessionVoice
  }
}

function makeUtterance(text: string) {
  const utterance = new SpeechSynthesisUtterance(text)
  const uri = preferredVoice()
  const voice = speechSynthesis.getVoices().find((item) => item.voiceURI === uri)
  if (voice) utterance.voice = voice
  utterance.lang = voice?.lang || (/[\u3400-\u9fff]/.test(text) ? 'zh-CN' : navigator.language)
  return utterance
}

export function ReadAloud({ text }: { text: string }) {
  const [active, setActive] = useState(false)
  const playback = useRef<SpeechSynthesisUtterance | null>(null)
  useEffect(
    () => () => {
      if (playback.current) {
        playback.current = null
        window.speechSynthesis?.cancel()
      }
    },
    [],
  )
  if (!window.speechSynthesis) return null
  const toggle = () => {
    if (active) {
      speechSynthesis.cancel()
      playback.current = null
      setActive(false)
      return
    }
    speechSynthesis.cancel()
    const utterance = makeUtterance(text)
    playback.current = utterance
    const finished = () => {
      if (playback.current === utterance) {
        playback.current = null
        setActive(false)
      }
    }
    utterance.onend = finished
    utterance.onerror = finished
    setActive(true)
    speechSynthesis.speak(utterance)
  }
  return (
    <button
      type="button"
      onClick={toggle}
      title={active ? '停止朗读' : '朗读回复'}
      aria-label={active ? '停止朗读' : '朗读回复'}
      className="rounded p-1.5 hover:bg-muted"
    >
      {active ? <Square className="size-3.5" /> : <Volume2 className="size-3.5" />}
    </button>
  )
}

/** A turn-taking session. Recognition is stopped while the device speaks. */
export function VoiceSession({
  busy,
  answer,
  onSend,
  onStop,
  onClose,
}: {
  busy: boolean
  answer: { id: string; text: string; status: string } | undefined
  onSend: (text: string, rejected: () => void) => Promise<boolean>
  onStop: () => void
  onClose: () => void
}) {
  const [phase, setPhase] = useState<'ready' | 'listening' | 'waiting' | 'speaking' | 'paused'>(
    'ready',
  )
  const [voices, setVoices] = useState(() => speechSynthesis.getVoices())
  const [voiceURI, setVoiceURI] = useState(preferredVoice)
  useEffect(() => {
    const update = () => setVoices(speechSynthesis.getVoices())
    speechSynthesis.addEventListener('voiceschanged', update)
    update()
    return () => speechSynthesis.removeEventListener('voiceschanged', update)
  }, [])
  const [interrupted, setInterrupted] = useState(false)
  const activeTurn = useRef(false)
  const [transcript, setTranscript] = useState('')
  const [error, setError] = useState('')
  const engine = useRef<Recognition | null>(null)
  const playback = useRef<SpeechSynthesisUtterance | null>(null)
  const seen = useRef(answer?.id)
  const sequence = useRef(0)
  const clear = () => {
    sequence.current++
    const r = engine.current
    if (r) {
      r.onresult = null
      r.onend = null
      r.onerror = null
      r.abort()
      engine.current = null
    }
    if (playback.current) {
      playback.current.onend = null
      playback.current.onerror = null
      playback.current = null
      speechSynthesis.cancel()
    }
  }
  useEffect(() => {
    const pause = () => {
      if (!activeTurn.current) return
      clear()
      setInterrupted(true)
      setPhase('paused')
    }
    const hidden = () => {
      if (document.hidden) pause()
    }
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', pause)
    return () => {
      clear()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', pause)
    }
  }, [])
  const [unsent, setUnsent] = useState(false)
  const submit = (text: string) => {
    const turn = sequence.current
    const rejected = () => {
      if (sequence.current !== turn) return
      setUnsent(true)
      setPhase('paused')
      setError('语音消息未发送，可重试。')
    }
    seen.current = answer?.id
    setUnsent(false)
    setError('')
    setPhase('waiting')
    void onSend(text, rejected).then((accepted) => {
      if (!accepted) rejected()
    }).catch(rejected)
  }
  const listen = () => {
    if (document.hidden) return
    clear()
    activeTurn.current = true
    setInterrupted(false)
    setError('')
    setTranscript('')
    setUnsent(false)
    const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    if (!Engine) {
      setError('此浏览器不支持语音识别')
      setPhase('paused')
      return
    }
    const r = new Engine()
    engine.current = r
    r.lang = document.documentElement.lang || navigator.language
    const turn = sequence.current
    let received = false
    r.onresult = (e) => {
      if (received || sequence.current !== turn) return
      const text = Array.from(e.results, (row) => row[0]?.transcript ?? '')
        .join('')
        .trim()
      if (!text) return
      received = true
      r.stop()
      setTranscript(text)
      submit(text)
    }
    r.onend = () => {
      if (sequence.current === turn && !received) setPhase('paused')
    }
    r.onerror = (e) => {
      if (sequence.current === turn) {
        setError(e.error === 'not-allowed' ? '请允许浏览器使用麦克风' : '语音识别已暂停，请重试')
        setPhase('paused')
      }
    }
    try {
      r.start()
      setPhase('listening')
    } catch {
      setError('麦克风启动失败')
      setPhase('paused')
    }
  }
  useEffect(() => {
    if (
      phase !== 'waiting' ||
      busy ||
      !answer ||
      answer.id === seen.current ||
      answer.status === 'streaming'
    )
      return
    if (answer.status !== 'done' || !answer.text) {
      setPhase('paused')
      return
    }
    const utterance = makeUtterance(answer.text)
    playback.current = utterance
    utterance.onend = () => {
      if (playback.current === utterance) {
        playback.current = null
        seen.current = answer.id
        listen()
      }
    }
    utterance.onerror = () => {
      if (playback.current === utterance) {
        playback.current = null
        setPhase('paused')
      }
    }
    setPhase('speaking')
    speechSynthesis.speak(utterance)
  }, [phase, busy, answer])
  const labels = {
    ready: '准备就绪',
    listening: '正在听…',
    waiting: '正在等待回答…',
    speaking: '正在朗读…',
    paused: '已暂停',
  }
  return (
    <Modal title="语音对话" onClose={onClose}>
      <div className="space-y-4 p-5">
        <p role="status">{labels[phase]}</p>
        <label className="block text-sm">
          朗读声音
          <select
            className="mt-1 block min-h-11 w-full rounded-lg border border-line bg-surface px-2"
            value={voices.some((v) => v.voiceURI === voiceURI) ? voiceURI : ''}
            onChange={(e) => {
              sessionVoice = e.target.value
              setVoiceURI(e.target.value)
              try {
                localStorage.setItem(voiceKey, e.target.value)
              } catch {
                // Device storage may be disabled.
              }
            }}
          >
            <option value="">自动选择</option>
            {voices.map((v) => <option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}
          </select>
        </label>
        {transcript && <p className="text-sm text-fg-soft">{transcript}</p>}
        {error && <p role="alert">{error}</p>}
        {unsent && transcript && <Button disabled={busy} onClick={() => submit(transcript)}>重发语音消息</Button>}
        {phase === 'waiting' ? (
          <Button
            onClick={() => {
              activeTurn.current = false
              onStop()
              clear()
              setPhase('paused')
            }}
          >
            停止回答
          </Button>
        ) : phase === 'listening' ? (
          <Button
            onClick={() => {
              activeTurn.current = false
              clear()
              setPhase('paused')
            }}
          >
            暂停麦克风
          </Button>
        ) : (
          <Button disabled={busy} onClick={() => {
            if (interrupted && transcript && answer?.status === 'done' && answer.id !== seen.current) {
              setInterrupted(false)
              setPhase('waiting')
            } else listen()
          }}>
            {phase === 'speaking' ? '打断并说话' : interrupted ? '继续语音对话' : '开始说话'}
          </Button>
        )}
      </div>
    </Modal>
  )
}
export const supportsVoiceSession =
  !!(browser.SpeechRecognition ?? browser.webkitSpeechRecognition) && !!window.speechSynthesis
