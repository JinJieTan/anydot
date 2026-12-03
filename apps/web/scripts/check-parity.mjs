import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium, webkit } from 'playwright-core'

// Run against the production preview to exercise the split bundles and the WASM worker.
const origin = process.env.PARITY_ORIGIN || 'http://localhost:4173'
const engine = process.env.PARITY_BROWSER === 'webkit' ? webkit : chromium
const browser = await engine.launch(
  process.env.PARITY_CHANNEL ? { channel: process.env.PARITY_CHANNEL } : {},
)
try {
  for (const width of [320, 390, 1280]) {
    const mobile = width < 768
    const page = await browser.newPage({
      viewport: { width, height: 740 },
      isMobile: mobile,
      hasTouch: mobile,
    })
    await page.addInitScript(() => {
      const synthesis = new EventTarget()
      synthesis.getVoices = () => [{ name: '测试声音', lang: 'zh-CN', voiceURI: 'test:zh' }]
      synthesis.speak = (utterance) => { window.testSpokenVoice = utterance.voice?.voiceURI }
      synthesis.cancel = () => {}
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synthesis })
      window.SpeechSynthesisUtterance = class {}
      window.SpeechRecognition = class {
        start() {
          window.testRecognition = this
        }
        abort() {
          window.dictationAborted = true
        }
        stop() {
          this.onend?.()
        }
      }
    })
    const errors = []
    page.on('pageerror', (e) => { errors.push(e.message); console.error(e.message) })
    const conversation = {
      id: 'chat',
      modelId: 'text',
      projectId: 'project',
      parentId: 'parent',
      title: '季度产品评审'.repeat(12),
    }
    const source = {
      title: '季度公告',
      url: 'https://example.org/quarter',
      description: '季度公告摘要',
    }
    const answer = {
      sources: [source],
      id: 'answer',
      role: 'assistant',
      text: `季度报告\n\n${'本期数据分析。\n\n'.repeat(60)}$x^2$\n\n$$\n${'a+b+'.repeat(32)}c\n$$\n\n本季度新增三个站点。[来源 1](${source.url})` + String.raw`

行内 \(x_1\)，独立公式 \[
y^2
\]` + "\n\n`\\(literal\\)`",
      status: 'done',
      media: [],
    }
    const searchQueries = []
    let accountRequests = 0
    let listRequests = 0
    let historyRequests = 0
    let modelRequests = 0
    await page.route('**/ctl/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      let json = {}
      if (path.endsWith('/account') && ++accountRequests === 1)
        return route.fulfill({ status: 503, json: { error: '暂时离线' } })
      if (path.endsWith('/account'))
        json = {
          user: { id: 1, email: 'guest@example.test' },
          entitlement: { available: 100 },
          payments: [],
          methods: [],
          plans: [{ id: 'member' }],
        }
      else if (path.endsWith('/models')) {
        // Leave one request pending to exercise the client timeout and retry path.
        if (++modelRequests === 1 && width === 320) return
        if (modelRequests === 1) return route.fulfill({ status: 503, json: { error: '暂时离线' } })
        json = {
          models: [
            { id: 'text', name: '对话', kind: 'chat' },
            { id: 'vision', name: '看图模型', kind: 'chat', vision: true },
            { id: 'image', name: '图片', kind: 'image' },
          ],
        }
      } else if (path.endsWith('/media')) {
        json = { media: { id: 'draft-image', mime: 'image/png' } }
      } else if (path.endsWith('/conversations')) {
        if (++listRequests === 1) return route.fulfill({ status: 503, json: { error: '暂时离线' } })
        const q = new URL(route.request().url()).searchParams.get('q')
        json = {
          conversations: [
            q
              ? { ...conversation, match: { messageId: 'answer', excerpt: '季度报告' } }
              : conversation,
          ],
        }
      } else if (path.endsWith('/conversations/chat')) {
        if (++historyRequests === 1)
          return route.fulfill({ status: 503, json: { error: '暂时离线' } })
        json = { conversation, messages: [answer] }
      } else if (path.includes('/canvas/')) json = { versions: [] }
      else if (path.endsWith('/documents'))
        json = { documents: path.includes('/projects/') ? [{ id: 'brief', name: '项目说明' }] : [] }
      else if (path.endsWith('/documents/brief')) json = { content: '第 2 页\n采用完整季度' }
      else if (path.endsWith('/search')) {
        const { query } = route.request().postDataJSON()
        searchQueries.push(query)
        if (searchQueries.length === 2)
          return route.fulfill({ status: 503, json: { error: '搜索暂时失败' } })
        json = {
          sources: [
            { title: query, url: `https://example.org/${query}`, description: `${query}摘要` },
          ],
        }
      }
      return route.fulfill({ json })
    })
    await page.goto(new URL('/#/c/chat', origin).href)
    await page.getByRole('button', { name: '重新连接' }).click()
    const initialComposer = page.getByRole('textbox', { name: '输入消息' })
    await initialComposer.fill('保留这段草稿')
    await page.getByRole('button', { name: '重新载入模型' }).click()
    await page.waitForFunction(() => !document.querySelector('button[aria-label="发送"]')?.disabled)
    assert.equal(await initialComposer.inputValue(), '保留这段草稿')
    await page.getByRole('button', { name: '重新加载对话' }).click()
    await page.getByText('季度报告', { exact: true }).first().waitFor()
    assert.equal(await initialComposer.inputValue(), '保留这段草稿')
    if (mobile) await page.getByRole('button', { name: '菜单', exact: true }).click()
    await page.getByRole('button', { name: '重试加载列表' }).click()
    await page.getByRole('link', { name: conversation.title, exact: true }).first().waitFor()
    const more = page.getByRole('button', { name: '更多操作' }).first()
    await more.click()
    await page.keyboard.press('ArrowDown')
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), '归档')
    await page.keyboard.press('Escape')
    assert.equal(await more.evaluate((el) => el === document.activeElement), true)
    await more.click()
    await page.getByRole('menuitem', { name: '重命名' }).click()
    const titleInput = page.getByRole('textbox', { name: '对话标题' })
    await titleInput.fill('正在选词')
    for (const key of ['Enter', 'Escape']) {
      for (const composition of [{ isComposing: true }, { keyCode: 229 }]) {
        await titleInput.dispatchEvent('keydown', { key, ...composition })
        assert.equal(await titleInput.inputValue(), '正在选词')
        assert.ok(await titleInput.evaluate((el) => document.activeElement === el))
      }
    }
    await titleInput.press('Enter')
    await titleInput.waitFor({ state: 'hidden' })
    if (mobile) {
      const first = page.getByRole('button', { name: '关闭菜单' })
      const last = page.getByRole('button', { name: /^主题：/ })
      await first.focus()
      await page.keyboard.press('Shift+Tab')
      assert.ok(await last.evaluate((el) => document.activeElement === el))
      await page.keyboard.press('Tab')
      assert.ok(await first.evaluate((el) => document.activeElement === el))
      await page.keyboard.press('Escape')
      assert.ok(
        await page
          .getByRole('button', { name: '菜单', exact: true })
          .evaluate((el) => el === document.activeElement),
      )
    }
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      await page.getByRole('button', { name: '语音输入', exact: true }).click()
      await page.getByRole('button', { name: '结束听写' }).waitFor()
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      await page.getByRole('button', { name: '语音输入', exact: true }).waitFor()
      assert.ok(
        await page.evaluate(() => window.dictationAborted && !window.testRecognition.onresult),
      )
    } else {
      assert.equal(await page.getByRole('button', { name: '语音输入', exact: true }).count(), 0)
    }
    assert.equal(await initialComposer.inputValue(), '保留这段草稿')
    for (const event of [{ isComposing: true }, { keyCode: 229 }]) {
      const allowed = await initialComposer.evaluate(
        (el, init) =>
          el.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Enter',
              bubbles: true,
              cancelable: true,
              ...init,
            }),
          ),
        event,
      )
      assert.ok(allowed, 'candidate confirmation must reach the IME')
      assert.equal(await initialComposer.inputValue(), '保留这段草稿')
    }
    await page
      .locator('input[type=file][accept*=".xlsx"]')
      .setInputFiles(fileURLToPath(new URL('./fixtures/quarterly.xlsx', import.meta.url)))
    await page.waitForFunction(() =>
      document.querySelector('textarea[aria-label="输入消息"]').value.includes('工作表「说明」'),
    )
    assert.match(await initialComposer.inputValue(), /工作表「销量」[\s\S]*华东\t28[\s\S]*本季度/)
    await page
      .locator('input[type=file][accept*=".pptx"]')
      .setInputFiles(fileURLToPath(new URL('./fixtures/quarterly.pptx', import.meta.url)))
    await page.waitForFunction(() =>
      document.querySelector('textarea[aria-label="输入消息"]').value.includes('第 2 张幻灯片'),
    )
    assert.match(
      await initialComposer.inputValue(),
      /第 1 张幻灯片\n区域销量[\s\S]*第 2 张幻灯片\n季度展望/,
    )
    await initialComposer.fill('保留这段草稿')
    for (const reload of [false, true]) {
      if (reload) await page.reload()
      await page.locator('.md .katex-display').first().waitFor()
      assert.equal(await page.locator('.md .katex math').count(), 4)
      assert.equal(await page.locator('.md code').filter({ hasText: 'literal' }).first().textContent(), String.raw`\(literal\)`)
      if (mobile)
        assert.ok(
          await page
            .locator('.md .katex-display').first()
            .evaluate((el) => el.scrollWidth > el.clientWidth),
        )
      const history = page.getByRole('region', { name: '对话记录' })
      await history.evaluate((el) => {
        el.scrollTop = 100
      })
      const jump = page.getByRole('button', { name: '回到底部' })
      await jump.waitFor()
      const viewport = page.viewportSize()
      await page.setViewportSize({ ...viewport, height: viewport.height - 90 })
      assert.equal(await history.evaluate((el) => Math.round(el.scrollTop)), 100)
      await jump.click()
      const atBottom = () => {
        const el = document.querySelector('[aria-label="对话记录"]')
        return el.scrollHeight - el.clientHeight - el.scrollTop < 2
      }
      await page.waitForFunction(atBottom)
      await page.setViewportSize(viewport)
      await page.waitForFunction(atBottom)
      const inline = page.getByRole('button', { name: `来源 1，${source.title}` })
      await inline.click()
      const citation = page.getByRole('dialog', { name: '引用来源' })
      await citation.getByText('本季度新增三个站点。', { exact: true }).waitFor()
      await citation.getByText(`搜索摘要：${source.description}`).waitFor()
      assert.equal(await citation.getByRole('link', { name: '打开原文' }).getAttribute('href'), source.url)
      await citation.getByRole('button', { name: '关闭' }).click()
      await page.getByText('检索来源（1）', { exact: true }).click()
      const link = page.getByRole('link', { name: source.title, exact: true })
      await link.waitFor()
      assert.equal(await link.getAttribute('href'), source.url)
      await page.context().route(source.url, (route) =>
        route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<p>Quarterly report</p>',
        }),
      )
      const [original] = await Promise.all([
        page.waitForEvent('popup'),
        link.click(),
      ])
      await original.getByText('Quarterly report').waitFor()
      await original.close()
    }
    if (mobile) await page.getByRole('button', { name: '对话工具' }).click()
    const [transcript] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '导出对话文字' }).click(),
    ])
    const chunks = []
    for await (const part of await transcript.createReadStream()) chunks.push(part)
    const markdown = Buffer.concat(chunks).toString('utf8')
    assert.ok(
      markdown.includes(answer.text) && markdown.includes(`1. ${source.title} — ${source.url}`),
    )
    await page.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }),
    )
    await page.getByRole('button', { name: '复制', exact: true }).first().click()
    assert.equal(await page.getByLabel('待复制的文字').inputValue(), answer.text)
    await page
      .getByRole('dialog', { name: '手动复制' })
      .getByRole('button', { name: '关闭' })
      .click()
    if (mobile) await page.getByRole('button', { name: '对话工具' }).click()
    await page.getByRole('button', { name: '对话资料' }).click()
    await page.getByRole('button', { name: '整个项目' }).click()
    await page.getByRole('button', { name: '引用到提问' }).click()
    const composer = page.getByRole('textbox', { name: '输入消息' })
    assert.match(await composer.inputValue(), /项目说明 第 2 页 §1/)
    await page.getByRole('button', { name: '编辑画布' }).click()
    const draft = page.getByRole('textbox', { name: '画布内容' })
    await draft.fill('console.log([2,3,5].reduce((a,b)=>a+b)); typeof fetch')
    await page.getByRole('button', { name: '运行 JavaScript' }).click()
    await page.getByLabel('运行输出').filter({ hasText: '10\nundefined' }).waitFor()
    await page.getByText('分析表格', { exact: true }).click()
    await page.getByLabel('选择 CSV 或 TSV').setInputFiles({
      name: 'sample.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('组,得分\n甲,2\n乙,6\n丙,\n'),
    })
    await page.getByLabel('分析列').selectOption('1')
    const [chart] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: '下载分布图 PNG' }).click(),
    ])
    assert.equal(await chart.failure(), null)
    assert.equal(chart.suggestedFilename(), 'sample.csv-分布.png')
    await page.getByRole('button', { name: '将统计写入画布' }).click()
    assert.match(await draft.inputValue(), /平均值：4/)
    page.once('dialog', (dialog) => dialog.accept())
    await page.keyboard.press('Escape')
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      await page.getByRole('button', { name: '搜索资料' }).click()
      await page.getByText('多步研究', { exact: true }).click()
      await page.getByLabel('研究计划，每行一个子问题，最多六个').fill('产量\n价格')
      await page.getByRole('button', { name: '执行研究计划', exact: true }).click()
      await page.getByText('搜索暂时失败', { exact: true }).waitFor()
      await page.reload()
      await page.getByRole('button', { name: '搜索资料' }).click()
      await page.getByText('多步研究', { exact: true }).click()
      await page.getByText('搜索摘要：产量摘要', { exact: true }).waitFor()
      await page.getByRole('button', { name: '继续或重试检索' }).click()
      await page.getByText('搜索摘要：价格摘要', { exact: true }).waitFor()
      await page.getByLabel('采用来源').last().check()
      await page.getByRole('button', { name: '将研究资料加入提问' }).click()
      assert.match(await composer.inputValue(), /价格摘要/)
      assert.doesNotMatch(await composer.inputValue(), /产量摘要/)
      assert.deepEqual(searchQueries, ['产量', '价格', '价格'])
    } else {
      assert.equal(await page.getByRole('button', { name: '搜索资料', exact: true }).count(), 0)
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    for (const visit of [1, 2]) {
      if (mobile) await page.getByRole('button', { name: '菜单', exact: true }).click()
      await page.getByRole('textbox', { name: '搜索对话' }).fill('季度报告')
      await page.getByRole('link', { name: /季度报告/ }).click()
      await page.waitForFunction(() => {
        const message = document.getElementById('message-answer')
        const history = document.querySelector('[aria-label="对话记录"]')
        return (
          message === document.activeElement &&
          Math.abs(message.getBoundingClientRect().top - history.getBoundingClientRect().top) < 24
        )
      })
      if (visit === 1)
        await page.getByRole('region', { name: '对话记录' }).evaluate((el) => {
          el.scrollTop = el.scrollHeight
        })
    }
    if (process.env.VITE_ADVANCED_TOOLS === 'true') {
      if (mobile) await page.getByRole('button', { name: '对话工具' }).click()
      await page.getByRole('button', { name: '语音对话', exact: true }).click()
      await page.getByLabel('朗读声音').selectOption('test:zh')
      await page.getByRole('button', { name: '开始说话' }).click()
      await page.getByText('正在听…', { exact: true }).waitFor()
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
      await page.getByText('已暂停', { exact: true }).waitFor()
      assert.ok(await page.evaluate(() => window.testRecognition.onresult === null))
      await page.getByRole('button', { name: '继续语音对话' }).click()
      await page.getByText('正在听…', { exact: true }).waitFor()
      const attempts = []
      await page.route('**/conversations/chat/chat', async (route) => {
        attempts.push(route.request().postDataJSON().text)
        await route.fulfill({ status: 503, json: { error: '暂时离线' } })
      })
      await page.evaluate(() => window.testRecognition.onresult({ results: [[{ transcript: '保留这条语音' }]] }))
      const retryVoice = page.getByRole('button', { name: '重发语音消息' })
      await retryVoice.click()
      await retryVoice.waitFor()
      assert.deepEqual(attempts, ['保留这条语音', '保留这条语音'])
      await page.reload()
      await page.getByRole('button', { name: '朗读回复' }).first().click()
      assert.equal(await page.evaluate(() => window.testSpokenVoice), 'test:zh')
    } else {
      assert.equal(await page.getByRole('button', { name: '朗读回复', exact: true }).count(), 0)
    }
    const pickModel = async (name) => {
      await page.locator('button[aria-haspopup="listbox"]').click()
      await page.getByRole('option', { name }).click()
    }
    await pickModel(/看图模型/)
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'draft.png', mimeType: 'image/png', buffer: Buffer.from('draft'),
    })
    const removeImage = page.getByRole('button', { name: '移除', exact: true })
    await removeImage.waitFor()
    await pickModel(/对话/)
    await page.getByText('图片已保留。', { exact: false }).waitFor()
    assert.ok(await page.getByRole('button', { name: '发送', exact: true }).isDisabled())
    await pickModel(/看图模型/)
    assert.ok(await removeImage.isVisible())
    assert.ok(await page.getByRole('button', { name: '发送', exact: true }).isEnabled())
    assert.deepEqual(errors, [])
    console.log(`${engine.name()} ${width}px passed`)
    await page.close()
  }
} finally {
  await browser.close()
}
