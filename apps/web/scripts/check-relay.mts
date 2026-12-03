/// <reference lib="dom" />
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, webkit } from 'playwright-core'
import { preview } from 'vite'
import { startRelay } from '../../relay/src/server'

// Exercise the built frontend and an isolated Relay. Mail delivery, model output and search results use fixtures.
const port = Number(process.env.PARITY_PORT || 4489)
const origin = `http://127.0.0.1:${port}`
const dataDir = await mkdtemp(join(tmpdir(), 'anydot-browser-'))
const cleanup: (() => Promise<unknown>)[] = [() => rm(dataDir, { recursive: true, force: true })]
const engine = process.env.PARITY_BROWSER === 'webkit' ? webkit : chromium
try {
  let setupCode = '',
    mailCode = ''
  let cutReply = false
  let holdFirstReply = true
  let finishReply: (() => void) | undefined
  let edits = 0
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  let searchCount = 0
  let finishOldSearch: (() => void) | undefined
  const launchRelay = (listenPort = 0) =>
    startRelay(
      {
        port: listenPort,
        host: '127.0.0.1',
        auth: 'open',
        allowedUpstreams: [],
        dataDir,
        publicUrl: `${origin}/ctl`,
        vapidSubject: 'mailto:test@example.org',
        maxConnectionsPerIp: 20,
        messageRate: 50,
      },
      {
        log: (...args) => {
          setupCode ||= /setup code (\w+)/.exec(args.join(' '))?.[1] ?? ''
        },
        mailer: async (mail) => {
          mailCode = /(\d{6})/.exec(mail.subject)?.[1] ?? ''
        },
        fetch: async (url, init) => {
          if (String(url).endsWith('/images/edits')) {
            const reference = (init?.body as FormData).get('image[]') as Blob
            assert.equal(Buffer.from(await reference.arrayBuffer()).toString('base64'), png)
            if (++edits === 1)
              return Response.json({ error: { message: '暂时无法修改' } }, { status: 503 })
            return Response.json({ data: [{ b64_json: png }] })
          }
          if (String(url).endsWith('/images/generations'))
            return Response.json({ data: [{ b64_json: png }] })
          if (String(url).includes('prop=extracts'))
            return Response.json({
              query: { pages: { 20: { extract: '季度报告确认新增三个站点。' } } },
            })
          if (/wikipedia\.org|api\.search\.brave\.com/.test(String(url)) && ++searchCount === 2) {
            // Simulate a slow upstream that ignores cancellation and resolves after the retry.
            await new Promise<void>((resolve) => {
              finishOldSearch = resolve
            })
          }
          if (String(url).includes('wikipedia.org'))
            return Response.json({
              query: { search: [{ title: '研究公告', pageid: 20, snippet: '公告索引' }] },
            })
          if (String(url).includes('api.search.brave.com'))
            return Response.json({
              web: {
                results: [
                  {
                    title: '研究公告',
                    url: 'https://example.org/report',
                    description: '公告索引',
                    extra_snippets: ['季度报告确认新增三个站点。'],
                  },
                ],
              },
            })
          if (cutReply) {
            cutReply = false
            return new Response('data: {"choices":[{"delta":{"content":"已收到的前半段"}}]}\n\n')
          }
          if (holdFirstReply) {
            holdFirstReply = false
            const encoder = new TextEncoder()
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(
                    encoder.encode('data: {"choices":[{"delta":{"content":"验收"}}]}\n\n'),
                  )
                  finishReply = () => {
                    controller.enqueue(
                      encoder.encode(
                        'data: {"choices":[{"delta":{"content":"回复"}}]}\n\ndata: [DONE]\n\n',
                      ),
                    )
                    controller.close()
                  }
                },
              }),
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          }
          const messages = JSON.parse(String(init?.body)).messages
          const question = messages.at(-1)?.content
          if (typeof question === 'string' && question.includes('引用链路验收')) {
            const evidenceUrl = process.env.BRAVE_SEARCH_API_KEY
              ? 'https://example.org/report'
              : 'https://zh.wikipedia.org/?curid=20'
            const content = `本季新增三个站点。[来源 1](${evidenceUrl})`
            return new Response(
              `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
            )
          }
          if (typeof question === 'string' && question.includes('已保存的引用材料')) {
            assert.match(question, /季度报告确认新增三个站点/)
            return new Response(
              'data: {"choices":[{"delta":{"content":"材料支持新增站点的数量。"}}]}\n\ndata: [DONE]\n\n',
            )
          }
          return new Response(
            'data: {"choices":[{"delta":{"content":"验收回复"}}]}\n\ndata: [DONE]\n\n',
            {
              headers: { 'Content-Type': 'text/event-stream' },
            },
          )
        },
      },
    )
  let relay = await launchRelay()
  cleanup.push(() => relay.close())
  let session = ''
  async function admin<T = unknown>(method: string, path: string, body: unknown) {
    const res = await fetch(`${relay.url}/admin/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session}` },
      body: JSON.stringify(body),
    })
    assert.ok(res.ok, `${path}: ${res.status}`)
    return (await res.json()) as T
  }
  session = (
    await admin<{ session: string }>('POST', '/setup', {
      code: setupCode,
      username: 'admin',
      password: 'local-only-parity',
    })
  ).session
  const channel = await admin<{ channels: { id: string }[] }>('POST', '/channels', {
    name: 'fixture',
    baseUrl: 'https://fixture.example.org',
    apiKey: 'fixture',
  })
  await admin('POST', '/models', {
    id: 'text',
    channelId: channel.channels[0]!.id,
    upstreamModel: 'fixture',
  })
  await admin('POST', '/models', {
    id: 'paint',
    kind: 'image',
    channelId: channel.channels[0]!.id,
    upstreamModel: 'paint',
  })
  await admin('PUT', '/default-llm', { enabled: true })
  const server = await preview({
    preview: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      proxy: { '/ctl': { target: relay.url, rewrite: (p) => p.replace(/^\/ctl/, '') } },
    },
  })
  cleanup.push(() => server.close())
  const cdp = process.env.PARITY_ANDROID_CDP
  const browser = cdp
    ? await chromium.connectOverCDP(cdp)
    : await engine.launch(process.env.PARITY_CHANNEL ? { channel: process.env.PARITY_CHANNEL } : {})
  cleanup.push(() => browser.close())
  const page = cdp
    ? await browser.contexts()[0]!.newPage()
    : await (
        await browser.newContext({
          viewport: { width: 390, height: 740 },
          isMobile: true,
          hasTouch: true,
        })
      ).newPage()
  const mathRequests: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/MathMarkdown-')) mathRequests.push(r.url())
  })
  await page.bringToFront()
  await page.goto(origin)
  const resting = await page.evaluate(() => visualViewport!.height)
  await page.getByRole('button', { name: '没有账号？注册' }).click()
  await page.getByPlaceholder('邮箱').fill('browser@qq.com')
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/send-code') && r.ok()),
    page.getByRole('button', { name: '获取验证码' }).click(),
  ])
  await page.getByPlaceholder('6 位验证码').fill(mailCode)
  await page.getByPlaceholder('设置密码（至少 8 位）').fill('kettle-orbit-91')
  await page.getByRole('button', { name: '注册并登录' }).click()
  const composer = page.getByRole('textbox', { name: '输入消息' })
  if (cdp) {
    await composer.waitFor()
    await page.reload()
    await composer.waitFor()
    const target = await composer.boundingBox()
    assert.ok(target)
    const touch = await page.context().newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: target.x + 10, y: target.y + 10 }],
    })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForFunction((h) => visualViewport!.height < h - 100, resting)
    const bounds = await page.getByRole('button', { name: '发送', exact: true }).boundingBox()
    const visible = await page.evaluate(() => visualViewport!.height + visualViewport!.offsetTop)
    assert.ok(
      bounds && bounds.y >= 0 && bounds.y + bounds.height <= visible,
      `Send control outside keyboard viewport: ${JSON.stringify(bounds)}, bottom ${visible}`,
    )
    console.log(
      `Android keyboard: ${resting}px to ${visible}px, send bottom ${bounds.y + bounds.height}px`,
    )
  }
  const send = page.getByRole('button', { name: '发送', exact: true })
  if (!cdp) {
    await page.route(
      '**/conversations/*/chat',
      (route) => route.fulfill({ status: 503, json: { error: '暂时无法发送' } }),
      { times: 1 },
    )
    await composer.fill('保留新对话首条消息')
    await send.click()
    await page.getByText('暂时无法发送', { exact: true }).waitFor()
    assert.equal(await composer.inputValue(), '保留新对话首条消息')
    await page.reload()
    await composer.waitFor()
    assert.equal(await composer.inputValue(), '保留新对话首条消息')
  }
  await composer.fill('第一版问题')
  await send.click()
  {
    await page.getByText('验收', { exact: true }).waitFor()
    const mirror = await page.context().newPage()
    await mirror.bringToFront()
    await mirror.goto(page.url())
    await mirror.getByText('正在同步其他窗口中的回答…').waitFor()
    await mirror.getByText('验收', { exact: true }).waitFor()
    await mirror.getByRole('status').filter({ hasText: '正在生成回答' }).waitFor()
    const next = mirror.getByRole('textbox', { name: '输入消息' })
    await next.fill('保留草稿')
    await mirror.getByRole('button', { name: '停止', exact: true }).waitFor()
    await page.reload()
    await page.getByText('正在同步其他窗口中的回答…').waitFor()
    await mirror.bringToFront()
    finishReply!()
    await mirror.getByText('验收回复', { exact: true }).waitFor()
    await mirror.getByRole('status').filter({ hasText: '回答已完成' }).waitFor()
    assert.equal(await next.inputValue(), '保留草稿')
    assert.ok(await mirror.getByRole('button', { name: '发送', exact: true }).isEnabled())
    await mirror.close()
    await page.bringToFront()
  }
  await page.getByText('验收回复', { exact: true }).waitFor()
  const original = page.url()
  await page.reload()
  await page.getByText('验收回复', { exact: true }).waitFor()
  assert.deepEqual(mathRequests, [], 'plain-text chat should not load math assets')
  if (cdp) {
    console.log(
      'Android keyboard, foreground recovery, cross-tab reply and persisted history passed',
    )
    await page.close()
  } else {
    await page.getByRole('button', { name: '菜单', exact: true }).click()
    await page.getByRole('textbox', { name: '搜索对话' }).fill('验收回复')
    await page.getByRole('link', { name: /验收回复/ }).click()
    const focusedHit = page.locator('[id^="message-"].ring-2')
    await focusedHit.waitFor()
    assert.ok((await focusedHit.textContent())?.includes('验收回复'))
    await page.reload()
    await focusedHit.waitFor()
    assert.ok((await focusedHit.textContent())?.includes('验收回复'))
    await page.getByRole('button', { name: '编辑后重新发送' }).click()
    await page.getByLabel('编辑消息').fill('第二版问题')
    await page.getByRole('button', { name: '重新发送', exact: true }).click()
    await page.waitForURL((url) => url.href !== original && /^#\/c\/[\w-]+$/.test(url.hash))
    await page.getByText('验收回复', { exact: true }).waitFor()
    await page.reload()
    await page.getByText('第二版问题', { exact: true }).last().waitFor()
    await page.goto(original)
    await page.getByText('第一版问题', { exact: true }).last().waitFor()
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      const openResearch = async () => {
        await page.getByRole('button', { name: '搜索资料' }).click()
        await page.getByText('多步研究', { exact: true }).click()
      }
      await openResearch()
      await page.getByLabel('研究计划，每行一个子问题，最多六个').fill('季度总结\n季度展望')
      await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/research') && r.status() === 202),
        page.getByRole('button', { name: '在后台执行研究计划' }).click(),
      ])
      await page.getByText(/后台检索中.*已处理 1 \/ 2/).waitFor()
      const taskUrl = `${origin}/ctl/web/conversations/${new URL(original).hash.slice(4)}/research`
      const duplicate = await page.request.post(taskUrl, { data: { queries: ['重复提交'] } })
      assert.equal(duplicate.status(), 409)
      if (process.env.PARITY_RESTART) {
        const port = Number(new URL(relay.url).port)
        await relay.close()
        relay = await launchRelay(port)
        await page.reload()
        await openResearch()
      } else {
        await page.getByRole('button', { name: '取消后台研究' }).click()
      }
      await page.getByText(/后台检索已停止/).waitFor()
      // Fresh tab has the account cookie but no session-scoped research draft.
      const fresh = await page.context().newPage()
      await fresh.goto(original)
      await fresh.getByRole('button', { name: '搜索资料' }).click()
      await fresh.getByText('多步研究', { exact: true }).click()
      await fresh.getByRole('button', { name: '继续后台未完成的步骤' }).click()
      await fresh.getByText(/后台检索已结束/).waitFor()
      assert.equal(searchCount, 3)
      assert.ok(finishOldSearch)
      finishOldSearch()
      await fresh.close()
      await page.reload()
      await openResearch()
      await page.getByRole('button', { name: '载入后台结果并核对来源' }).click()
      await page.getByText('搜索摘要：公告索引', { exact: true }).last().waitFor()
      await page
        .getByText(process.env.BRAVE_SEARCH_API_KEY ? '查看搜索引擎摘录' : '查看原文片段', {
          exact: true,
        })
        .last()
        .click()
      await page.getByText('季度报告确认新增三个站点。', { exact: true }).last().waitFor()
    } else {
      assert.equal(await page.getByRole('button', { name: '搜索资料', exact: true }).count(), 0)
    }
    const post = async (path: string, data: Record<string, string>) => {
      const res = await page.request.post(`${origin}/ctl/web/${path}`, { data })
      assert.ok(res.ok(), `${path} returned ${res.status()}`)
      return res.json()
    }
    const project = await post('projects', { name: '季度评审' })
    await page.goto(`${origin}/#/projects`)
    await page.getByRole('button', { name: '资料', exact: true }).click()
    await page
      .getByLabel('添加文档')
      .setInputFiles(fileURLToPath(new URL('./fixtures/quarterly.pptx', import.meta.url)))
    await page.getByText('季度展望', { exact: false }).last().waitFor()
    const { conversation } = await post('conversations', { title: '整理进项目', modelId: 'text' })
    await page.goto(`${origin}/#/c/${conversation.id}`)
    await page.reload()
    await page.getByRole('button', { name: '菜单', exact: true }).click()
    const row = page.getByRole('link', { name: '整理进项目', exact: true }).locator('..')
    await row.getByRole('button', { name: '更多操作' }).click()
    await page.getByRole('menuitem', { name: '移动到项目' }).click()
    await page.getByLabel('所属项目').selectOption(project.id)
    await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === 'PATCH' && r.url().endsWith(conversation.id) && r.ok(),
      ),
      page.getByRole('button', { name: '保存', exact: true }).click(),
    ])
    await page.reload()
    await page.getByRole('button', { name: '对话工具' }).click()
    await page.getByRole('button', { name: '对话资料' }).click()
    await page.getByRole('button', { name: '整个项目' }).click()
    await page.getByLabel('搜索原文').fill('季度展望')
    await page.getByRole('button', { name: '引用到提问' }).click()
    const citation = await composer.inputValue()
    assert.match(citation, /quarterly\.pptx 第 2 张幻灯片 §\d+/)
    assert.match(citation, /季度展望/)
    await send.click()
    await page.getByText('验收回复', { exact: true }).waitFor()
    await page.reload()
    const persisted = await page.request.get(`${origin}/ctl/web/conversations/${conversation.id}`)
    assert.equal((await persisted.json()).messages[0].text, citation.trim())
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      const online = await page.request.post(
        `${origin}/ctl/web/conversations/${conversation.id}/chat`,
        { data: { text: '引用链路验收', search: true } },
      )
      assert.equal(online.status(), 200)
      await page.reload()
      await composer.fill('未发送的独立草稿')
      await page.getByRole('button', { name: '来源 1，研究公告' }).click()
      const evidence = page.getByRole('dialog', { name: '引用来源' })
      await evidence.getByText('本季新增三个站点。', { exact: true }).waitFor()
      await evidence.getByRole('button', { name: '在对话中核对依据' }).click()
      await page.getByText('材料支持新增站点的数量。', { exact: true }).waitFor()
      await page.reload()
      await page.getByText('材料支持新增站点的数量。', { exact: true }).waitFor()
      assert.equal(await composer.inputValue(), '未发送的独立草稿')
    }
    await post('generations', {
      conversationId: conversation.id,
      modelId: 'paint',
      prompt: '验收原图',
    })
    const openGallery = async () => {
      await page.getByRole('button', { name: '对话工具' }).click()
      await page.getByRole('button', { name: '对话图片' }).click()
    }
    await openGallery()
    await page.getByRole('button', { name: '验收原图' }).click()
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      await page.getByRole('button', { name: '编辑这张图' }).click()
      const editPrompt = page.getByPlaceholder('描述希望对原图做哪些修改')
      await editPrompt.fill('改成蓝色')
      await page.getByRole('button', { name: '生成修改版' }).click()
      await page.getByRole('button', { name: '恢复参数并重试' }).waitFor()
      await page.reload()
      await openGallery()
      await page.getByRole('button', { name: '恢复参数并重试' }).click()
      assert.equal(await editPrompt.inputValue(), '改成蓝色')
      await page.getByRole('button', { name: '生成修改版' }).click()
      await page.getByRole('button', { name: '改成蓝色', exact: true }).waitFor()
    } else {
      assert.equal(await page.getByRole('button', { name: '编辑这张图', exact: true }).count(), 0)
    }
    holdFirstReply = true
    await page.reload()
    await composer.fill('跨窗口停止')
    await send.click()
    await page.getByText('验收', { exact: true }).waitFor()
    const observer = await page.context().newPage()
    await observer.goto(page.url())
    await observer.getByRole('button', { name: '停止', exact: true }).click()
    await observer.getByText('已停止', { exact: true }).waitFor()
    await observer.getByRole('status').filter({ hasText: '回答已停止' }).waitFor()
    await page.getByText('已停止', { exact: true }).waitFor()
    await observer.close()
    cutReply = true
    await composer.fill('提前断流')
    await send.click()
    await page.getByText('上游连接中断，已保留收到的回答', { exact: false }).waitFor()
    await page.reload()
    const skip = page.getByRole('button', { name: '跳到最近回答' })
    await skip.focus()
    await skip.press('Enter')
    const partial = page.getByRole('article', { name: /助手回答$/ }).last()
    assert.ok(await partial.evaluate(el => el === document.activeElement))
    await partial.getByRole('heading', { name: /助手回答$/ }).waitFor()
    await partial.getByText('已收到的前半段', { exact: true }).waitFor()
    await page.getByRole('status').filter({ hasText: '回答生成失败，已保留部分回答' }).waitFor()
    await page.getByText('上游连接中断，已保留收到的回答', { exact: false }).waitFor()
    const openPreferences = async () => {
      await page.getByRole('button', { name: '菜单', exact: true }).click()
      await page.getByRole('button', { name: /browser@qq.com/ }).click()
      await page.getByText('个性化偏好', { exact: true }).click()
    }
    await openPreferences()
    await page.getByLabel('跨对话记忆').check()
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      await page.getByLabel('自动记住我在普通对话中表达的语言、详略和单位偏好').check()
      await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/web/preferences') && r.request().method() === 'PATCH' && r.ok()),
        page.getByRole('button', { name: '保存偏好' }).click(),
      ])
      await page.reload()
      await composer.fill('我更喜欢公制单位。')
      await send.click()
      await page.getByText('我更喜欢公制单位。', { exact: true }).waitFor()
      await openPreferences()
      await page.getByText('自动记住', { exact: true }).waitFor()
      await page.getByRole('button', { name: '忘记', exact: true }).click()
      await page.getByText('自动记住', { exact: true }).waitFor({ state: 'hidden' })
      assert.equal(edits, 2)
    }
    console.log(
      `${engine.name()}: chat, branching and persisted project citation passed`,
    )
  }
} finally {
  for (const close of cleanup.reverse()) await close()
}
