import { afterEach, expect, it, vi } from 'vitest'
import { streamChat } from './api'

afterEach(() => vi.unstubAllGlobals())

it('reports a truncated reply while preserving text received before disconnection', async () => {
  vi.stubGlobal('fetch', async () => new Response('data: {"type":"delta","text":"部分回复"}\n\n'))
  const onEvent = vi.fn()
  await expect(
    streamChat('conversation', { modelId: 'chat' }, onEvent, new AbortController().signal),
  ).rejects.toThrow('连接中断')
  expect(onEvent).toHaveBeenCalledWith({ type: 'delta', text: '部分回复' })
})

it('accepts a terminal event even if the reply has no text', async () => {
  vi.stubGlobal('fetch', async () => new Response('data: {"type":"done","status":"stopped"}\n\n'))
  await streamChat('conversation', { modelId: 'chat' }, vi.fn(), new AbortController().signal)
})
