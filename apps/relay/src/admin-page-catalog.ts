/**
 * Admin pages for channels, models (priced in points) and the web app's
 * limits and storage, spliced into ADMIN_PAGE. Uses the page's helpers and
 * the table/row/pill/short helpers from admin-page-users. This is a template
 * literal: no backticks or ${ in the script.
 */

export const CATALOG_NAV = /* html */ `
      <a href="#/catalog" data-page="catalog">渠道与模型</a>
`

export const CATALOG_NAV_CONFIG = /* html */ `      <a href="#/webapp" data-page="webapp">网页版与存储</a>
`

export const CATALOG_SECTIONS = /* html */ `
      <section class="page" data-page="catalog" data-title="渠道与模型">
        <p class="lead soft">渠道是上游的接口地址和 Key，只在服务器上，用户看不到。模型是用户在网页版和桌面端看到、选择的东西，每个模型指向一个渠道，并设定消耗的<b>点数</b>。添加第一个模型后，默认服务商就按这里的模型和渠道转发，不再用「默认服务商」页里的单一上游。同一个上游模型想按不同渠道或价格卖，就建多个模型，起不同的名字。</p>
        <div class="card">
          <h2 id="chFormTitle">添加渠道</h2>
          <form id="chForm" class="grid2">
            <label class="field"><span>名称（只有你看得到）</span><input name="name" maxlength="60" required placeholder="比如：aitechflux 主线"></label>
            <label class="field"><span>Base URL</span><input name="baseUrl" required placeholder="https://aitechflux.com/v1"></label>
            <label class="field"><span>API Key <span id="chKeyHint"></span></span><input name="apiKey" type="password" autocomplete="off" placeholder="编辑时留空则不修改"></label>
            <label class="field"><span>备注（可选）</span><input name="note" maxlength="300"></label>
            <div style="grid-column:1/-1" class="row"><button class="primary">保存渠道</button><button type="button" id="chCancel" class="hidden">取消编辑</button></div>
          </form>
        </div>
        <div class="card"><div class="scroll"><table class="t" id="chTable"></table></div></div>

        <div class="card">
          <h2 id="mdFormTitle">添加模型</h2>
          <form id="mdForm" class="grid2">
            <label class="field"><span>模型 ID（用户和客户端调用的名字，不能改）</span><input name="id" maxlength="80" required placeholder="gpt-5-mini"></label>
            <label class="field"><span>显示名称</span><input name="name" maxlength="80" placeholder="GPT-5 mini"></label>
            <label class="field"><span>类型</span><select name="kind"><option value="chat">对话</option><option value="image">图片</option><option value="video">视频</option></select></label>
            <label class="field"><span>渠道</span><select name="channelId" required></select></label>
            <label class="field"><span>上游模型 ID（渠道里的真实名字，留空则同上）</span><input name="upstreamModel" maxlength="120"></label>
            <label class="field"><span>说明（可选）</span><input name="description" maxlength="300"></label>
            <label class="field"><span>输入点数 / 1000 token（对话）</span><input name="inPrice" type="number" step="any" min="0" value="0"></label>
            <label class="field"><span>输出点数 / 1000 token（对话）</span><input name="outPrice" type="number" step="any" min="0" value="0"></label>
            <label class="field"><span>每次点数（对话每次请求；图片每张）</span><input name="callPrice" type="number" step="any" min="0" value="0"></label>
            <label class="field"><span>每次包含 token（对话；每次点数覆盖这么多 token，超出部分按输入/输出价收费；0 = 全部按 token 收费）</span><input name="includedTokens" type="number" step="1" min="0" value="0"></label>
            <label class="field"><span>每秒点数（视频）</span><input name="secondPrice" type="number" step="any" min="0" value="0"></label>
            <label class="field"><span>排序（小的在前）</span><input name="sort" type="number" value="0"></label>
            <div class="row" style="align-self:end">
              <label class="check" style="margin:0"><input name="vision" type="checkbox"><span>支持看图</span></label>
              <label class="check" style="margin:0"><input name="reasoning" type="checkbox"><span>有思考过程</span></label>
              <label class="check" style="margin:0"><input name="enabled" type="checkbox" checked><span>上架</span></label>
            </div>
            <div style="grid-column:1/-1" class="row"><button class="primary">保存模型</button><button type="button" id="mdCancel" class="hidden">取消编辑</button></div>
          </form>
        </div>
        <div class="card"><div class="scroll"><table class="t" id="mdTable"></table></div></div>
      </section>

      <section class="page" data-page="webapp" data-title="网页版与存储">
        <p class="lead soft">网页版的对话、图片都存在服务器的数据库里，图片和上传的文件放在对象存储（Cloudflare R2）。点数的发放在 套餐 和 注册与登录 里设置。</p>
        <form id="webForm">
          <div class="card">
            <h2>网页版限制</h2>
            <div class="grid2">
              <label class="field"><span>每人最多保留对话数</span><input name="maxConversations" type="number" min="1"></label>
              <label class="field"><span>单条消息字数上限</span><input name="maxMessageChars" type="number" min="100"></label>
              <label class="field"><span>单次生成图片数上限</span><input name="maxImagesPerRequest" type="number" min="1" max="10"></label>
              <label class="field"><span>每人同时进行的生成任务数</span><input name="maxRunningJobs" type="number" min="1" max="20"></label>
            </div>
            <button class="primary">保存</button>
          </div>
        </form>
        <form id="mediaForm">
          <div class="card">
            <h2>文件存储</h2>
            <p class="soft">选 R2 前先在 Cloudflare → R2 新建一个 Bucket，再到「管理 R2 API 令牌」创建一个对该 Bucket 有读写权限的令牌，把 Endpoint（形如 https://账号ID.r2.cloudflarestorage.com）、Access Key ID 和 Secret Access Key 填在下面。Bucket 保持私有，文件都由服务器代为读取。切换存储方式只影响之后的新文件，旧文件仍从原来的地方读取。<b id="mediaState"></b></p>
            <div class="grid2">
              <label class="field"><span>存储方式</span><select name="driver"><option value="local">服务器磁盘（DATA_DIR/media）</option><option value="r2">Cloudflare R2</option></select></label>
              <label class="field"><span>Endpoint</span><input name="endpoint" placeholder="https://xxxx.r2.cloudflarestorage.com"></label>
              <label class="field"><span>Bucket</span><input name="bucket"></label>
              <label class="field"><span>Access Key ID</span><input name="accessKeyId" autocomplete="off"></label>
              <label class="field"><span>Secret Access Key <span id="mediaKeyHint"></span></span><input name="secretAccessKey" type="password" autocomplete="off" placeholder="留空则不修改"></label>
              <span></span>
              <label class="field"><span>普通用户文件保留天数（0 为永久）</span><input name="retentionDays" type="number" min="0"></label>
              <label class="field"><span>会员文件保留天数（0 为永久）</span><input name="memberRetentionDays" type="number" min="0"></label>
              <label class="field"><span>单个上传上限（MB）</span><input name="maxUploadMB" type="number" min="1" max="100"></label>
              <label class="field"><span>每人存储容量（MB）</span><input name="userQuotaMB" type="number" min="1"></label>
            </div>
            <div class="row"><button class="primary">保存</button><button type="button" id="mediaTest">测试 R2 连接</button><span class="soft">用表单里填的值写入、读取、删除一个测试文件，不会保存设置</span></div>
          </div>
        </form>
      </section>
`

export const CATALOG_SCRIPT = /* js */ `
  // ── channels and models ──
  var cat = { channels: [], models: [] }
  var editingChannel = null
  var editingModel = null
  var KINDS = { chat: '对话', image: '图片', video: '视频' }
  function priceText(m) {
    if (m.kind === 'chat') return '输入 ' + m.inPrice + ' / 输出 ' + m.outPrice + ' 每千 token' + (m.callPrice ? ' + ' + m.callPrice + ' 每次' : '') + (m.includedTokens ? '（每次含 ' + m.includedTokens + ' token）' : '')
    if (m.kind === 'image') return m.callPrice + ' 每张'
    return m.secondPrice + ' 每秒' + (m.callPrice ? ' + ' + m.callPrice + ' 每次' : '')
  }
  function renderCatalog(r) {
    cat = r
    var names = {}
    r.channels.forEach(function (c) { names[c.id] = c.name })
    table($('chTable'), ['渠道', '地址', 'Key', '模型数', '状态', ''], r.channels.map(function (c) {
      var edit = el('button', { textContent: '编辑' })
      edit.onclick = function () { editChannel(c) }
      var test = el('button', { textContent: '测试' })
      test.onclick = function () {
        test.disabled = true
        call('POST', '/channels/' + c.id + '/test').then(function (t) {
          test.disabled = false
          toast(t.ok ? '连接成功，上游有 ' + t.models.length + ' 个模型' : '连接失败：' + t.error, !t.ok)
        }).catch(function (e) { test.disabled = false; fail(e) })
      }
      var toggle = el('button', { textContent: c.enabled ? '停用' : '启用' })
      toggle.onclick = function () { call('PUT', '/channels/' + c.id, { enabled: !c.enabled }).then(renderCatalog).catch(fail) }
      var del = el('button', { className: 'danger', textContent: '删除' })
      del.onclick = function () { if (confirm('删除渠道「' + c.name + '」？')) call('DELETE', '/channels/' + c.id).then(renderCatalog).catch(fail) }
      return row([c.name + (c.note ? '（' + c.note + '）' : ''), c.baseUrl, c.keyHint || '-', c.models, pill(c.enabled ? '启用' : '停用', c.enabled ? 'ok' : 'gray'),
        el('div', { className: 'row' }, [edit, test, toggle, del])])
    }), '还没有渠道')
    var sel = $('mdForm').channelId
    var cur = sel.value
    fill(sel, r.channels.map(function (c) { return el('option', { value: c.id, textContent: c.name }) }))
    if (cur) sel.value = cur
    table($('mdTable'), ['模型', '类型', '渠道 → 上游模型', '点数', '状态', ''], r.models.map(function (m) {
      var edit = el('button', { textContent: '编辑' })
      edit.onclick = function () { editModel(m) }
      var toggle = el('button', { textContent: m.enabled ? '下架' : '上架' })
      toggle.onclick = function () { call('PUT', '/models/' + encodeURIComponent(m.id), { enabled: !m.enabled }).then(renderCatalog).catch(fail) }
      var del = el('button', { className: 'danger', textContent: '删除' })
      del.onclick = function () { if (confirm('删除模型「' + m.id + '」？')) call('DELETE', '/models/' + encodeURIComponent(m.id)).then(renderCatalog).catch(fail) }
      return row([m.name === m.id ? m.id : m.name + '（' + m.id + '）', KINDS[m.kind] + (m.vision ? ' · 看图' : '') + (m.reasoning ? ' · 思考' : ''),
        (names[m.channelId] || '?') + ' → ' + m.upstreamModel, priceText(m), pill(m.enabled ? '上架' : '下架', m.enabled ? 'ok' : 'gray'),
        el('div', { className: 'row' }, [edit, toggle, del])])
    }), '还没有模型，添加第一个后默认服务商就改用这里的渠道')
  }
  function editChannel(c) {
    editingChannel = c
    var f = $('chForm')
    f.name.value = c ? c.name : ''
    f.baseUrl.value = c ? c.baseUrl : ''
    f.apiKey.value = ''
    f.note.value = c ? c.note : ''
    $('chKeyHint').textContent = c ? '（当前 ' + (c.keyHint || '未设置') + '）' : ''
    $('chFormTitle').textContent = c ? '编辑渠道：' + c.name : '添加渠道'
    $('chCancel').classList.toggle('hidden', !c)
    if (c) f.scrollIntoView({ behavior: 'smooth' })
  }
  $('chCancel').onclick = function () { editChannel(null) }
  $('chForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    var body = { name: f.name.value, baseUrl: f.baseUrl.value, apiKey: f.apiKey.value, note: f.note.value }
    var req = editingChannel ? call('PUT', '/channels/' + editingChannel.id, body) : call('POST', '/channels', body)
    req.then(function (r) { renderCatalog(r); editChannel(null); toast('已保存') }).catch(fail)
  }
  function editModel(m) {
    editingModel = m
    var f = $('mdForm')
    f.id.value = m ? m.id : ''
    f.id.disabled = !!m
    f.name.value = m ? m.name : ''
    f.kind.value = m ? m.kind : 'chat'
    if (m) f.channelId.value = m.channelId
    f.upstreamModel.value = m ? m.upstreamModel : ''
    f.description.value = m ? m.description : ''
    f.inPrice.value = m ? m.inPrice : 0
    f.outPrice.value = m ? m.outPrice : 0
    f.callPrice.value = m ? m.callPrice : 0
    f.includedTokens.value = m ? m.includedTokens : 0
    f.secondPrice.value = m ? m.secondPrice : 0
    f.sort.value = m ? m.sort : 0
    f.vision.checked = m ? m.vision : false
    f.reasoning.checked = m ? m.reasoning : false
    f.enabled.checked = m ? m.enabled : true
    $('mdFormTitle').textContent = m ? '编辑模型：' + m.id : '添加模型'
    $('mdCancel').classList.toggle('hidden', !m)
    if (m) f.scrollIntoView({ behavior: 'smooth' })
  }
  $('mdCancel').onclick = function () { editModel(null) }
  $('mdForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    var body = { id: f.id.value, name: f.name.value, kind: f.kind.value, channelId: f.channelId.value, upstreamModel: f.upstreamModel.value,
      description: f.description.value, inPrice: f.inPrice.value, outPrice: f.outPrice.value, callPrice: f.callPrice.value,
      includedTokens: f.includedTokens.value, secondPrice: f.secondPrice.value, sort: f.sort.value, vision: f.vision.checked, reasoning: f.reasoning.checked, enabled: f.enabled.checked }
    var req = editingModel ? call('PUT', '/models/' + encodeURIComponent(editingModel.id), body) : call('POST', '/models', body)
    req.then(function (r) { renderCatalog(r); editModel(null); toast('已保存') }).catch(fail)
  }
  function loadCatalog() { return call('GET', '/catalog').then(renderCatalog).catch(fail) }

  // ── web app limits and storage ──
  function renderWeb(r) {
    var s = r.settings
    var w = $('webForm')
    Object.keys(s.web).forEach(function (k) { if (w[k]) w[k].value = s.web[k] })
    var m = $('mediaForm')
    ;['driver', 'endpoint', 'bucket', 'accessKeyId', 'retentionDays', 'memberRetentionDays', 'maxUploadMB', 'userQuotaMB'].forEach(function (k) { m[k].value = s.media[k] })
    m.secretAccessKey.value = ''
    $('mediaKeyHint').textContent = s.media.secretAccessKeyHint ? '（当前 ' + s.media.secretAccessKeyHint + '）' : '（未设置）'
    $('mediaState').textContent = s.media.driver === 'r2' ? ' 当前使用 R2。' : ' 当前使用服务器磁盘，仅适合开发或小规模使用。'
  }
  function saveWeb(body) { return call('PUT', '/account-settings', body).then(function (r) { renderWeb(r); toast('已保存') }).catch(fail) }
  function loadWeb() { return call('GET', '/account-settings').then(renderWeb).catch(fail) }
  $('webForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    saveWeb({ web: { maxConversations: f.maxConversations.value, maxMessageChars: f.maxMessageChars.value, maxImagesPerRequest: f.maxImagesPerRequest.value, maxRunningJobs: f.maxRunningJobs.value } })
  }
  $('mediaTest').onclick = function () {
    var f = $('mediaForm'), b = $('mediaTest')
    b.disabled = true
    b.textContent = '测试中…'
    call('POST', '/media-test', { endpoint: f.endpoint.value, bucket: f.bucket.value, accessKeyId: f.accessKeyId.value, secretAccessKey: f.secretAccessKey.value })
      .then(function (r) { toast(r.message) }).catch(fail)
      .then(function () { b.disabled = false; b.textContent = '测试 R2 连接' })
  }
  $('mediaForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    saveWeb({ media: { driver: f.driver.value, endpoint: f.endpoint.value, bucket: f.bucket.value, accessKeyId: f.accessKeyId.value, secretAccessKey: f.secretAccessKey.value,
      retentionDays: f.retentionDays.value, memberRetentionDays: f.memberRetentionDays.value, maxUploadMB: f.maxUploadMB.value, userQuotaMB: f.userQuotaMB.value } })
  }
`
