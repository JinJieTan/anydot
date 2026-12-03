/**
 * Admin pages for accounts and payments, spliced into ADMIN_PAGE. The script
 * runs inside the page's IIFE and uses its helpers ($, el, fill, call, toast,
 * fail, fmt, num, lines, fields). Backslashes are doubled: this is a template
 * literal.
 */

export const USERS_STYLE = /* css */ `
  table.t { width:100%; border-collapse:collapse; font-size:13px; }
  table.t th { text-align:left; color:var(--soft); font-weight:normal; padding:6px 8px; border-bottom:1px solid var(--line); white-space:nowrap; }
  table.t td { padding:8px; border-bottom:1px solid var(--line); vertical-align:top; }
  table.t tr.click { cursor:pointer; }
  table.t tr.click:hover td { background:var(--accent-soft); }
  .scroll { overflow-x:auto; }
  .filters { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:12px; }
  .filters input, .filters select { width:auto; min-width:120px; }
  select { padding:7px 10px; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--fg); }
  .pager { display:flex; gap:8px; align-items:center; justify-content:flex-end; margin-top:10px; }
  .pill.ok { background:#2f7d4a22; color:var(--ok); }
  .pill.bad { background:#a15c0022; color:var(--warn); }
  .pill.gray { background:var(--line); color:var(--soft); }
  .kv { display:grid; grid-template-columns:140px 1fr; gap:6px 12px; }
  .kv > span:nth-child(odd) { color:var(--soft); }
  .copy { font-family:ui-monospace, Menlo, monospace; font-size:13px; padding:6px 10px; border:1px dashed var(--line); border-radius:8px; word-break:break-all; }
`

export const USERS_NAV = /* html */ `
      <a href="#/users" data-page="users">用户<span class="badge" id="navUsers"></span></a>
      <a href="#/usage" data-page="usage">请求记录</a>
      <a href="#/payments" data-page="payments">订单</a>
      <a href="#/plans" data-page="plans">套餐</a>
`
export const USERS_NAV_CONFIG = /* html */ `
      <a href="#/signup" data-page="signup">注册与登录</a>
      <a href="#/payment" data-page="payment">支付</a>
`
export const USERS_NAV_SECURITY = /* html */ `
      <a href="#/audit" data-page="audit">安全日志</a>
`

export const OVERVIEW_STATS = /* html */ `
        <div class="stats">
          <div class="stat"><b id="oUsers">0</b><span>注册用户</span></div>
          <div class="stat"><b id="oNew">0</b><span>今日新增</span></div>
          <div class="stat"><b id="oActive">0</b><span>今日活跃</span></div>
          <div class="stat"><b id="oPaying">0</b><span>付费会员（自动续费 <span id="oRenew">0</span>）</span></div>
          <div class="stat"><b id="oRevenue">0</b><span>本月收入</span></div>
          <div class="stat"><b id="oReq">0</b><span>今日请求</span></div>
          <div class="stat"><b id="oTokens">0</b><span>今日 token</span></div>
          <div class="stat"><b id="oFails">0</b><span>今日登录失败 · 封禁 IP <span id="oBans">0</span></span></div>
        </div>
`

export const USERS_SECTIONS = /* html */ `
      <section class="page" data-page="users" data-title="用户">
        <div class="card">
          <div class="filters">
            <input id="uQ" placeholder="搜索邮箱、名字、备注或 ID" style="flex:1">
            <select id="uStatus">
              <option value="">全部</option><option value="paying">付费中</option><option value="free">未付费</option>
              <option value="google">Google 登录</option><option value="locked">锁定中</option><option value="disabled">已停用</option>
            </select>
            <button id="uSearch" class="primary">搜索</button>
          </div>
          <div class="scroll"><table class="t" id="uTable"></table></div>
          <div class="pager" id="uPager"></div>
        </div>
      </section>

      <section class="page" data-page="user" data-title="用户详情">
        <p><a href="#/users" class="soft">← 返回用户列表</a></p>
        <div class="card"><h2 id="udTitle"></h2><div class="kv" id="udInfo"></div>
          <div class="row" style="margin-top:14px;flex-wrap:wrap">
            <button id="udToggle"></button><button id="udUnlock">解除锁定</button><button id="udLogout">强制下线</button>
            <button id="udNote">备注</button><span class="grow"></span><button id="udDelete" class="danger">删除用户</button>
          </div>
        </div>
        <div class="card">
          <h2>调整额度 / 会员</h2>
          <form id="udGrant" class="grid2">
            <label class="field"><span>点数（正数加到加油包，负数扣除）</span><input name="tokens" type="number" value="0"></label>
            <label class="field"><span>会员天数（负数为扣减）</span><input name="days" type="number" value="0"></label>
            <label class="field"><span>套餐（加天数时用）</span><select name="planId" id="udPlan"></select></label>
            <label class="field"><span>说明</span><input name="note" maxlength="100" placeholder="比如：补偿、活动赠送"></label>
            <div style="grid-column:1/-1"><button class="primary">确定</button></div>
          </form>
        </div>
        <div class="card"><h2>订单</h2><div class="scroll"><table class="t" id="udPays"></table></div></div>
        <div class="card"><h2>额度流水</h2><div class="scroll"><table class="t" id="udLedger"></table></div></div>
        <div class="card"><div class="row"><h2 style="margin:0">最近请求</h2><span class="grow"></span><a id="udUsageAll" class="soft">全部</a></div><p class="soft" id="udUsageSum"></p><div class="scroll"><table class="t" id="udUsage"></table></div></div>
        <div class="card"><h2>登录设备</h2><div class="scroll"><table class="t" id="udSessions"></table></div></div>
        <div class="card"><h2>安全记录</h2><div class="scroll"><table class="t" id="udEvents"></table></div></div>
      </section>

      <section class="page" data-page="usage" data-title="请求记录">
        <p class="lead soft">默认服务商的每次生成请求（只记录模型、token、耗时和状态，不保存对话内容）。保留天数在 注册与登录 里设置。</p>
        <div class="card">
          <div class="filters">
            <input id="lEmail" placeholder="用户邮箱或 ID">
            <select id="lKind"><option value="">全部类型</option><option value="chat">对话</option><option value="image">图片</option><option value="video">视频</option></select>
            <select id="lModel"><option value="">全部模型</option></select>
            <select id="lStatus"><option value="">全部状态</option><option value="ok">成功</option><option value="error">失败</option></select>
            <select id="lRange"><option value="1">今天</option><option value="7" selected>近 7 天</option><option value="30">近 30 天</option><option value="0">全部</option></select>
            <button id="lSearch" class="primary">查询</button>
          </div>
          <div class="stats" id="lSum"></div>
          <div class="scroll"><table class="t" id="lTable"></table></div>
          <div class="pager" id="lPager"></div>
        </div>
      </section>

      <section class="page" data-page="payments" data-title="订单">
        <p class="lead soft" id="pMode"></p>
        <div class="card">
          <div class="filters">
            <select id="pStatus"><option value="">全部</option><option value="paid">已支付</option><option value="pending">待支付</option><option value="failed">失败</option><option value="refunded">已退款</option></select>
            <button id="pSearch" class="primary">查询</button>
          </div>
          <div class="scroll"><table class="t" id="pTable"></table></div>
          <div class="pager" id="pPager"></div>
        </div>
      </section>

      <section class="page" data-page="plans" data-title="套餐">
        <p class="lead soft">用户在网页版右上角账号里看到上架的套餐。银行卡按月自动续费；支付宝/微信每次买 1 个月，到期需要再买。每月点数在每个周期开始时重置，不结转。改价格只影响之后的新订阅，已有的自动续费保持原价。</p>
        <div class="card">
          <h2 id="planFormTitle">新建套餐</h2>
          <form id="planForm" class="grid2">
            <label class="field"><span>名称</span><input name="name" maxlength="40" required placeholder="比如：标准版"></label>
            <label class="field"><span>卖点说明（可选，每行一条，用户在升级弹窗里按列表显示）</span><textarea name="description" maxlength="600" rows="3" placeholder="更高的对话额度&#10;优先使用新模型"></textarea></label>
            <label class="field"><span>月价</span><input name="price" type="number" step="0.01" min="0.01" required></label>
            <label class="field"><span>币种（支付宝/微信建议 cny）</span><input name="currency" value="cny" maxlength="3" required></label>
            <label class="field"><span>每月点数</span><input name="monthlyTokens" type="number" min="1" required></label>
            <label class="field"><span>排序（小的在前）</span><input name="sort" type="number" value="0"></label>
            <label class="field" style="grid-column:1/-1"><span>可用模型（空格分隔，留空则和默认服务商一致）</span><textarea name="models"></textarea></label>
            <label class="check" style="grid-column:1/-1"><input name="active" type="checkbox" checked><span>上架（用户可以购买）</span></label>
            <div style="grid-column:1/-1" class="row"><button class="primary">保存</button><button type="button" id="planCancel" class="hidden">取消编辑</button></div>
          </form>
        </div>
        <div class="card"><div class="scroll"><table class="t" id="planTable"></table></div></div>
      </section>

      <section class="page" data-page="signup" data-title="注册与登录">
        <form id="authForm">
          <div class="card">
            <h2>账号</h2>
            <label class="check"><input name="registration" type="checkbox"><span>开放新用户注册（邮箱和 Google）</span></label>
            <label class="check"><input name="requireLogin" type="checkbox"><span>默认服务商必须登录才能用<br><span class="soft">关闭后回到旧方式：没登录也能按 IP 次数免费用，兑换码也可以直接当 Key</span></span></label>
            <label class="check"><input name="blockAliases" type="checkbox"><span>禁止邮箱别名<br><span class="soft">拒绝 name+xxx@ 和 Gmail 加点的写法（无论是否勾选，同一个邮箱都只能注册一个账号）</span></span></label>
            <label class="field"><span>只允许这些邮箱域名（空格或换行分隔，留空表示不限）</span><textarea name="allowedDomains" placeholder="qq.com gmail.com 163.com 126.com outlook.com foxmail.com"></textarea></label>
            <div class="grid2">
              <label class="field"><span>新用户试用点数（0 为不送）</span><input name="trialTokens" type="number" min="0"></label>
              <label class="field"><span>试用有效天数（0 为永久）</span><input name="trialDays" type="number" min="0"></label>
              <label class="field"><span>登录有效天数（不用多久自动退出）</span><input name="sessionDays" type="number" min="1"></label>
              <label class="field"><span>请求记录保留天数</span><input name="usageRetentionDays" type="number" min="1"></label>
            </div>
            <label class="field"><span>网页版地址（支付和 Google 登录完成后回到这里；留空用 <code id="appUrlHint"></code>）</span><input name="appUrl" placeholder="https://anydot.app/"></label>
            <button class="primary">保存</button>
          </div>
        </form>
        <form id="turnstileForm">
          <div class="card">
            <h2>Cloudflare Turnstile 人机验证</h2>
            <p class="soft">登录、发送注册/找回验证码前都要先过人机验证，挡住脚本爆破和撞库。在 Cloudflare 控制台 → Turnstile 添加站点（域名填网页版的域名），把两个 Key 填在这里。<b id="tsState"></b></p>
            <div class="grid2">
              <label class="field"><span>Site Key</span><input name="siteKey" autocomplete="off"></label>
              <label class="field"><span>Secret Key <span id="tsHint"></span></span><input name="secretKey" type="password" autocomplete="off" placeholder="留空则不修改"></label>
            </div>
            <div class="row"><button class="primary">保存</button><button type="button" id="tsOff">关闭</button></div>
          </div>
        </form>
        <form id="googleForm">
          <div class="card">
            <h2>Google 登录</h2>
            <p class="soft">在 Google Cloud Console → API 和服务 → 凭据 里创建「OAuth 客户端 ID」（Web 应用），已获授权的重定向 URI 填：</p>
            <div class="copy" id="googleRedirect"></div>
            <div class="grid2" style="margin-top:12px">
              <label class="field"><span>Client ID</span><input name="clientId" autocomplete="off"></label>
              <label class="field"><span>Client Secret <span id="gHint"></span></span><input name="clientSecret" type="password" autocomplete="off" placeholder="留空则不修改"></label>
            </div>
            <div class="row"><button class="primary">保存</button><button type="button" id="gOff">关闭</button></div>
          </div>
        </form>
        <form id="smtpForm">
          <div class="card">
            <h2>发信（SMTP）</h2>
            <p class="soft">用来发注册和找回密码的验证码。可以用腾讯企业邮、阿里云邮件推送、Resend、SendGrid 等的 SMTP。</p>
            <div class="grid2">
              <label class="field"><span>服务器</span><input name="host" placeholder="smtp.resend.com"></label>
              <label class="field"><span>端口</span><input name="port" type="number" min="1" max="65535"></label>
              <label class="field"><span>用户名</span><input name="user" autocomplete="off"></label>
              <label class="field"><span>密码 <span id="smtpHint"></span></span><input name="pass" type="password" autocomplete="off" placeholder="留空则不修改"></label>
              <label class="field"><span>发件人</span><input name="from" placeholder="AnyDot &lt;no-reply@anydot.app&gt;"></label>
              <label class="check" style="align-self:end"><input name="secure" type="checkbox"><span>SSL/TLS 直连（465 端口勾选；587 不勾选，会自动 STARTTLS）</span></label>
            </div>
            <div class="row"><button class="primary">保存</button><input id="smtpTo" placeholder="测试收件邮箱" style="max-width:240px"><button type="button" id="smtpTest">发测试邮件</button></div>
          </div>
        </form>
      </section>

      <section class="page" data-page="payment" data-title="支付">
        <p class="lead soft">用 Stripe 收款。银行卡走订阅、每月自动扣款；支付宝和微信支付不能自动续费，每次付 1 个月。会员只在 Stripe 回调（webhook）验证签名后开通，用户支付完跳回来不会直接开通。<b id="payState"></b></p>
        <form id="stripeForm">
          <div class="card">
            <h2>Stripe 密钥</h2>
            <label class="field"><span>Secret Key（建议用只开了需要权限的受限密钥 rk_…）<span id="skHint"></span></span><input name="secretKey" type="password" autocomplete="off" placeholder="留空则不修改"></label>
            <p class="soft" style="margin-bottom:4px">在 Stripe 后台 → 开发者 → Webhooks 添加端点，地址：</p>
            <div class="copy" id="webhookUrl"></div>
            <p class="soft" style="margin:4px 0 12px">监听事件：checkout.session.completed、checkout.session.async_payment_succeeded、checkout.session.async_payment_failed、checkout.session.expired、invoice.paid、invoice.payment_failed、customer.subscription.created、customer.subscription.updated、customer.subscription.deleted、charge.refunded</p>
            <label class="field"><span>Webhook 签名密钥 <span id="whHint"></span></span><input name="webhookSecret" type="password" autocomplete="off" placeholder="whsec_…，留空则不修改"></label>
            <h2 style="margin-top:8px">支付方式</h2>
            <label class="check"><input name="card" type="checkbox"><span>银行卡（自动续费）<br><span class="soft">还需要在 Stripe 后台 → 设置 → Billing → Customer portal 打开客户门户，用户才能自己换卡和取消续费</span></span></label>
            <label class="check"><input name="alipay" type="checkbox"><span>支付宝（一次性 1 个月）</span></label>
            <label class="check"><input name="wechat" type="checkbox"><span>微信支付（一次性 1 个月）<br><span class="soft">支付宝和微信需要先在 Stripe 后台 → 设置 → Payment methods 里开通</span></span></label>
            <div class="row"><button class="primary">保存</button><button type="button" id="stripeTest">测试连接</button></div>
          </div>
        </form>
      </section>

      <section class="page" data-page="audit" data-title="安全日志">
        <p class="lead soft">登录、注册、验证码和后台操作的记录。同一 IP 在 1 小时内登录 8 个不同账号失败（撞库特征）会被自动封禁 24 小时；同一账号连续输错 5 次密码会锁定 15 分钟，之后每 5 次翻倍。</p>
        <div class="card">
          <h2>封禁中的 IP</h2>
          <div class="list" id="aBans"></div>
          <form id="banForm" class="row" style="margin-top:12px">
            <input name="ip" placeholder="IP 地址" style="max-width:220px"><input name="hours" type="number" value="24" style="max-width:90px"><span class="soft">小时</span><input name="reason" placeholder="原因（可选）"><button>封禁</button>
          </form>
        </div>
        <div class="card"><h2>24 小时内登录失败最多的 IP</h2><div class="scroll"><table class="t" id="aTop"></table></div></div>
        <div class="card">
          <div class="filters">
            <select id="aType"><option value="">全部事件</option><option value="login">登录</option><option value="register">注册</option><option value="send-code">发送验证码</option><option value="reset">找回密码</option><option value="google">Google 登录</option><option value="redeem">兑换</option><option value="ip-ban">自动封禁</option><option value="admin">后台操作</option></select>
            <select id="aOk"><option value="">成功和失败</option><option value="0">只看失败</option><option value="1">只看成功</option></select>
            <input id="aIp" placeholder="IP">
            <button id="aSearch" class="primary">查询</button>
          </div>
          <div class="scroll"><table class="t" id="aTable"></table></div>
          <div class="pager" id="aPager"></div>
        </div>
      </section>
`

export const USERS_SCRIPT = /* js */ `
  // ── accounts and payments ──
  var KIND = { chat: '对话', image: '图片', video: '视频', models: '模型列表' }
  var PAY_STATUS = { paid: ['已支付', 'ok'], pending: ['待支付', 'gray'], failed: ['失败', 'bad'], refunded: ['已退款', 'bad'], expired: ['已过期', 'gray'] }
  var METHOD = { card: '银行卡', alipay: '支付宝', wechat: '微信支付' }
  var EVENT = { login: '登录', register: '注册', 'send-code': '发送验证码', reset: '找回密码', google: 'Google 登录', 'google-link': '关联 Google', redeem: '兑换', 'ip-ban': '自动封禁', admin: '后台操作', password: '改密码', 'logout-all': '退出所有设备' }
  var money = function (amount, cur) {
    try { return Number(amount).toLocaleString('zh-CN', { style: 'currency', currency: String(cur).toUpperCase() }) } catch (e) { return amount + ' ' + cur }
  }
  var short = function (n) { n = Number(n) || 0; return n >= 1e8 ? (n / 1e8).toFixed(2) + ' 亿' : n >= 1e4 ? (n / 1e4).toFixed(1) + ' 万' : String(n) }
  var day = function (t) { return t ? new Date(t).toLocaleDateString('zh-CN') : '-' }
  var pill = function (text, cls) { return el('span', { className: 'pill ' + (cls || ''), textContent: text }) }
  function table(box, head, rows, empty) {
    var thead = el('tr', {}, head.map(function (h) { return el('th', { textContent: h }) }))
    var body = rows.length ? rows : [el('tr', {}, [el('td', { colSpan: head.length, className: 'soft', textContent: empty || '没有记录' })])]
    fill(box, [thead].concat(body))
  }
  var row = function (cells, onclick) {
    var tr = el('tr', { className: onclick ? 'click' : '' }, cells.map(function (c) {
      return el('td', {}, [c === null || c === undefined ? '' : (typeof c === 'object' ? c : String(c))])
    }))
    if (onclick) tr.onclick = onclick
    return tr
  }
  function pager(box, r, go) {
    var pages = Math.max(1, Math.ceil((r.total || 0) / r.pageSize))
    var prev = el('button', { textContent: '上一页', disabled: r.page <= 1 })
    var next = el('button', { textContent: '下一页', disabled: r.page >= pages })
    prev.onclick = function () { go(r.page - 1) }
    next.onclick = function () { go(r.page + 1) }
    fill(box, [el('span', { className: 'soft', textContent: '共 ' + num(r.total || 0) + ' 条 · 第 ' + r.page + '/' + pages + ' 页' }), prev, next])
  }
  function memberText(e) {
    if (e.active) return (e.plan ? e.plan.name : '会员') + ' · 到 ' + day(e.paidUntil) + (e.autoRenew ? '（自动续费）' : '')
    return '未付费'
  }
  function qs(o) {
    var p = []
    for (var k in o) if (o[k] !== '' && o[k] !== undefined && o[k] !== null) p.push(k + '=' + encodeURIComponent(o[k]))
    return p.length ? '?' + p.join('&') : ''
  }

  // overview
  function loadOverview() {
    return call('GET', '/overview2').then(function (o) {
      $('oUsers').textContent = num(o.users)
      $('oNew').textContent = num(o.newToday)
      $('oActive').textContent = num(o.activeToday)
      $('oPaying').textContent = num(o.paying)
      $('oRenew').textContent = num(o.autoRenew)
      $('oRevenue').textContent = o.revenueMonth.length ? o.revenueMonth.map(function (r) { return money(r.amount, r.currency) }).join(' + ') : '0'
      $('oReq').textContent = num(o.requestsToday)
      $('oTokens').textContent = short(o.tokensToday)
      $('oFails').textContent = num(o.loginFailsToday)
      $('oBans').textContent = num(o.bans)
      $('navUsers').textContent = o.users || ''
    })
  }

  // users
  var usersPage = 1
  function loadUsers(p) {
    if (p) usersPage = p
    return call('GET', '/users' + qs({ q: $('uQ').value.trim(), status: $('uStatus').value, page: usersPage })).then(function (r) {
      table($('uTable'), ['ID', '邮箱', '会员', '可用额度', '累计用量', '登录方式', '注册', '最近活跃', '状态'], r.items.map(function (u) {
        var e = u.entitlement
        var st = u.status === 'disabled' ? pill('已停用', 'bad') : u.lockedUntil > Date.now() ? pill('锁定中', 'bad') : pill('正常', 'ok')
        return row([u.id, u.email + (u.note ? '（' + u.note + '）' : ''), memberText(e), short(e.available), short(u.totalTokens) + ' / ' + num(u.totalRequests) + ' 次',
          [u.hasPassword ? '密码' : '', u.google ? 'Google' : ''].filter(Boolean).join(' + '), fmt(u.createdAt), fmt(u.lastSeenAt || u.lastLoginAt), st],
          function () { location.hash = '#/user/' + u.id })
      }), '没有用户')
      pager($('uPager'), r, loadUsers)
    }).catch(fail)
  }
  $('uSearch').onclick = function () { loadUsers(1) }
  $('uQ').onkeydown = function (e) { if (e.key === 'Enter') loadUsers(1) }
  $('uStatus').onchange = function () { loadUsers(1) }

  // user detail
  var detail = null
  function loadUser(id) {
    return Promise.all([call('GET', '/users/' + id), call('GET', '/plans')]).then(function (rs) { renderUser(rs[0], rs[1].items) }).catch(fail)
  }
  function renderUser(d, plans) {
    if (plans) fill($('udPlan'), plans.map(function (p) { return el('option', { value: p.id, textContent: p.name + (p.active ? '' : '（已下架）') }) }))
    detail = d
    var u = d.user, e = u.entitlement
    $('udTitle').textContent = u.email + '（#' + u.id + '）'
    var kv = [
      ['会员', memberText(e)],
      ['本期额度', e.active ? short(e.cycleUsed) + ' / ' + short(e.cycleQuota) + '，' + day(e.cycleEnd) + ' 重置' : '-'],
      ['试用额度', e.trialTokens ? short(e.trialTokens) + (e.trialExpiresAt ? '，' + day(e.trialExpiresAt) + ' 到期' : '') : '0'],
      ['加油包', short(e.bonusTokens)],
      ['可用合计', short(e.available)],
      ['累计用量', short(u.totalTokens) + ' token · ' + num(u.totalRequests) + ' 次 · 记录内 ' + num(d.usageSummary.requests) + ' 次'],
      ['登录方式', [u.hasPassword ? '邮箱密码' : '', u.google ? 'Google' : ''].filter(Boolean).join('、') || '-'],
      ['注册', fmt(u.createdAt) + '，IP ' + (u.createdIp || '-')],
      ['最近登录', fmt(u.lastLoginAt)],
      ['状态', u.status === 'disabled' ? '已停用' : u.lockedUntil > Date.now() ? '锁定到 ' + fmt(u.lockedUntil) : '正常'],
      ['Stripe 客户', u.stripeCustomer || '-'],
      ['备注', u.note || '-'],
    ]
    fill($('udInfo'), kv.reduce(function (a, x) { return a.concat([el('span', { textContent: x[0] }), el('span', { textContent: x[1] })]) }, []))
    $('udToggle').textContent = u.status === 'disabled' ? '启用' : '停用'
    $('udToggle').className = u.status === 'disabled' ? '' : 'danger'
    $('udUnlock').classList.toggle('hidden', !(u.lockedUntil > Date.now()))
    $('udUsageAll').href = '#/usage'
    $('udUsageAll').onclick = function () { $('lEmail').value = String(u.id) }
    table($('udPays'), ['时间', '套餐', '方式', '金额', '状态'], d.payments.map(function (p) {
      var s = PAY_STATUS[p.status] || [p.status]
      return row([fmt(p.paidAt || p.createdAt), p.planName, (METHOD[p.method] || p.method) + (p.kind === 'subscription' ? '（续费）' : ''), money(p.amount, p.currency), pill(s[0], s[1])])
    }))
    table($('udLedger'), ['时间', '类型', 'token', '天数', '说明'], d.ledger.map(function (l) {
      return row([fmt(l.at), l.kind, l.tokens ? num(l.tokens) : '', l.days || '', l.note])
    }))
    $('udUsageSum').textContent = '保留期内共 ' + num(d.usageSummary.requests) + ' 次，输入 ' + short(d.usageSummary.inputTokens) + '，输出 ' + short(d.usageSummary.outputTokens) + '，失败 ' + num(d.usageSummary.errors) + ' 次'
    table($('udUsage'), ['时间', '类型', '模型', '输入', '输出', '耗时', '状态'], d.usage.map(usageRow))
    table($('udSessions'), ['登录时间', '最近使用', '方式', 'IP', '设备'], d.sessions.map(function (s) {
      return row([fmt(s.created_at), fmt(s.last_seen_at), s.method, s.ip, s.user_agent])
    }), '没有登录中的设备')
    table($('udEvents'), ['时间', '事件', '结果', 'IP', '详情'], d.events.map(eventRow))
  }
  function userAction(method, path, body) {
    return call(method, '/users/' + detail.user.id + path, body).then(function (d) { renderUser(d); toast('已更新') }).catch(fail)
  }
  $('udToggle').onclick = function () {
    var off = detail.user.status !== 'disabled'
    if (off && !confirm('停用后这个用户会立即退出，不能再登录和使用。确定吗？')) return
    userAction('PUT', '', { status: off ? 'disabled' : 'active' })
  }
  $('udUnlock').onclick = function () { userAction('PUT', '', { unlock: true }) }
  $('udLogout').onclick = function () { if (confirm('让这个用户在所有设备上退出？')) userAction('POST', '/logout-all') }
  $('udNote').onclick = function () {
    var v = prompt('备注（只有后台能看到）', detail.user.note || '')
    if (v !== null) userAction('PUT', '', { note: v })
  }
  $('udDelete').onclick = function () {
    if (!confirm('删除用户 ' + detail.user.email + '？账号、额度和登录会一起删除，请求记录保留但不再关联。不能恢复。')) return
    call('DELETE', '/users/' + detail.user.id).then(function () { toast('已删除'); location.hash = '#/users' }).catch(fail)
  }
  $('udGrant').onsubmit = function (e) {
    e.preventDefault()
    var f = fields(e.target)
    userAction('POST', '/grant', f).then(function () { e.target.tokens.value = 0; e.target.days.value = 0; e.target.note.value = '' })
  }

  // usage
  var usagePage = 1
  function usageRow(l) {
    var ok = l.status >= 200 && l.status < 300
    return row([fmt(l.at), KIND[l.kind] || l.kind, l.model || '-', num(l.inputTokens), num(l.outputTokens),
      (l.durationMs / 1000).toFixed(1) + ' 秒' + (l.stream ? ' · 流式' : ''), pill(ok ? String(l.status) : l.status + (l.error ? ' ' + l.error : ''), ok ? 'ok' : 'bad')])
  }
  function loadUsage(p) {
    if (p) usagePage = p
    var range = Number($('lRange').value)
    var q = $('lEmail').value.trim()
    var params = { kind: $('lKind').value, model: $('lModel').value, status: $('lStatus').value, page: usagePage }
    if (/^\\d+$/.test(q)) params.user = q; else params.email = q
    if (range) { var d = new Date(); d.setHours(0, 0, 0, 0); params.from = d.getTime() - (range - 1) * 86400000 }
    return call('GET', '/usage' + qs(params)).then(function (r) {
      var cur = $('lModel').value
      fill($('lModel'), [el('option', { value: '', textContent: '全部模型' })].concat(r.models.map(function (m) { return el('option', { value: m, textContent: m, selected: m === cur }) })))
      var s = r.summary
      fill($('lSum'), [['请求', num(s.requests)], ['用户', num(s.users)], ['输入 token', short(s.inputTokens)], ['输出 token', short(s.outputTokens)], ['失败', num(s.errors)]].map(function (x) {
        return el('div', { className: 'stat' }, [el('b', { textContent: x[1] }), el('span', { textContent: x[0] })])
      }))
      table($('lTable'), ['时间', '用户', '类型', '模型', '输入', '输出', '耗时', '状态', 'IP'], r.items.map(function (l) {
        var tr = usageRow(l)
        tr.insertBefore(el('td', {}, [l.email || (l.userId ? '#' + l.userId : '未登录')]), tr.children[1])
        tr.append(el('td', { textContent: l.ip }))
        if (l.userId) { tr.className = 'click'; tr.onclick = function () { location.hash = '#/user/' + l.userId } }
        return tr
      }))
      pager($('lPager'), { total: s.requests, page: r.page, pageSize: r.pageSize }, loadUsage)
    }).catch(fail)
  }
  $('lSearch').onclick = function () { loadUsage(1) }
  ;['lKind', 'lModel', 'lStatus', 'lRange'].forEach(function (id) { $(id).onchange = function () { loadUsage(1) } })
  $('lEmail').onkeydown = function (e) { if (e.key === 'Enter') loadUsage(1) }

  // payments
  var payPage = 1
  function loadPayments(p) {
    if (p) payPage = p
    return call('GET', '/payments' + qs({ status: $('pStatus').value, page: payPage })).then(function (r) {
      $('pMode').textContent = r.live ? 'Stripe 正式模式。退款请在 Stripe 后台操作，全额退款会自动收回对应的会员天数。' : '当前是 Stripe 测试模式（或未配置），这里的订单不是真实收款。'
      table($('pTable'), ['时间', '用户', '套餐', '方式', '金额', '状态', 'Stripe'], r.items.map(function (p) {
        var s = PAY_STATUS[p.status] || [p.status]
        return row([fmt(p.paidAt || p.createdAt), p.email || '(已删除)', p.planName, (METHOD[p.method] || p.method) + (p.kind === 'subscription' ? '（订阅）' : ''),
          money(p.amount, p.currency), pill(s[0], s[1]), el('code', { textContent: p.invoice || p.paymentIntent || p.session || '' })],
          p.userId ? function () { location.hash = '#/user/' + p.userId } : null)
      }))
      pager($('pPager'), r, loadPayments)
    }).catch(fail)
  }
  $('pSearch').onclick = function () { loadPayments(1) }
  $('pStatus').onchange = function () { loadPayments(1) }

  // plans
  var editingPlan = null
  function renderPlans(r) {
    table($('planTable'), ['名称', '月价', '每月额度', '模型', '状态', ''], r.items.map(function (p) {
      var edit = el('button', { textContent: '编辑' })
      edit.onclick = function (ev) { ev.stopPropagation(); editPlan(p) }
      var toggle = el('button', { textContent: p.active ? '下架' : '上架' })
      toggle.onclick = function () { call('PUT', '/plans/' + p.id, { active: !p.active }).then(renderPlans).catch(fail) }
      var del = el('button', { className: 'danger', textContent: '删除' })
      del.onclick = function () {
        if (!confirm('删除套餐「' + p.name + '」？有人买过的套餐只会下架。')) return
        call('DELETE', '/plans/' + p.id).then(function (x) { renderPlans(x); toast(x.hidden ? '有人买过，已改为下架' : '已删除') }).catch(fail)
      }
      return row([p.name + (p.description ? '（' + p.description + '）' : ''), money(p.price, p.currency), short(p.monthlyTokens), p.models.length ? p.models.join(' ') : '同默认',
        pill(p.active ? '上架' : '下架', p.active ? 'ok' : 'gray'), el('div', { className: 'row' }, [edit, toggle, del])])
    }), '还没有套餐')
  }
  function editPlan(p) {
    editingPlan = p
    var f = $('planForm')
    f.name.value = p ? p.name : ''
    f.description.value = p ? p.description : ''
    f.price.value = p ? p.price : ''
    f.currency.value = p ? p.currency : 'cny'
    f.monthlyTokens.value = p ? p.monthlyTokens : ''
    f.sort.value = p ? p.sort : 0
    f.models.value = p ? p.models.join('\\n') : ''
    f.active.checked = p ? p.active : true
    $('planFormTitle').textContent = p ? '编辑套餐：' + p.name : '新建套餐'
    $('planCancel').classList.toggle('hidden', !p)
    if (p) f.scrollIntoView({ behavior: 'smooth' })
  }
  $('planCancel').onclick = function () { editPlan(null) }
  $('planForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    var body = { name: f.name.value, description: f.description.value, price: f.price.value, currency: f.currency.value,
      monthlyTokens: f.monthlyTokens.value, sort: f.sort.value, models: lines(f.models.value), active: f.active.checked }
    var req = editingPlan ? call('PUT', '/plans/' + editingPlan.id, body) : call('POST', '/plans', body)
    req.then(function (r) { renderPlans(r); editPlan(null); toast('已保存') }).catch(fail)
  }
  function loadPlans() { return call('GET', '/plans').then(renderPlans).catch(fail) }

  // settings
  var acct = null
  var hintText = function (h) { return h ? '（当前 ' + h + '）' : '（未设置）' }
  function renderAcct(r) {
    acct = r
    var s = r.settings
    var a = $('authForm')
    a.registration.checked = s.auth.registration
    a.requireLogin.checked = s.auth.requireLogin
    a.blockAliases.checked = s.auth.blockAliases
    a.allowedDomains.value = s.auth.allowedDomains.join('\\n')
    a.trialTokens.value = s.auth.trialTokens
    a.trialDays.value = s.auth.trialDays
    a.sessionDays.value = s.auth.sessionDays
    a.usageRetentionDays.value = s.usageRetentionDays
    a.appUrl.value = s.appUrl
    $('appUrlHint').textContent = r.appUrl
    var t = $('turnstileForm')
    t.siteKey.value = s.turnstile.siteKey
    t.secretKey.value = ''
    $('tsHint').textContent = hintText(s.turnstile.secretKeyHint)
    $('tsState').textContent = s.turnstile.secretKeyHint ? ' 已开启。' : ' 当前未开启，强烈建议上线前配置。'
    $('tsOff').classList.toggle('hidden', !s.turnstile.secretKeyHint)
    var g = $('googleForm')
    g.clientId.value = s.google.clientId
    g.clientSecret.value = ''
    $('gHint').textContent = hintText(s.google.clientSecretHint)
    $('gOff').classList.toggle('hidden', !s.google.clientId)
    $('googleRedirect').textContent = r.googleRedirect || '请先在 系统设置 里填写中继公开地址'
    var m = $('smtpForm')
    m.host.value = s.smtp.host
    m.port.value = s.smtp.port
    m.user.value = s.smtp.user
    m.pass.value = ''
    m.from.value = s.smtp.from
    m.secure.checked = s.smtp.secure
    $('smtpHint').textContent = hintText(s.smtp.passHint)
    var p = $('stripeForm')
    p.secretKey.value = ''
    p.webhookSecret.value = ''
    p.card.checked = s.stripe.card
    p.alipay.checked = s.stripe.alipay
    p.wechat.checked = s.stripe.wechat
    $('skHint').textContent = hintText(s.stripe.secretKeyHint)
    $('whHint').textContent = hintText(s.stripe.webhookSecretHint)
    $('webhookUrl').textContent = r.webhookUrl || '请先在 系统设置 里填写中继公开地址'
    $('payState').textContent = r.methods.length ? ' 已开通：' + r.methods.map(function (x) { return METHOD[x] }).join('、') + '。' : ' 当前未开通（需要 Secret Key 和 Webhook 签名密钥）。'
  }
  function saveAcct(body) { return call('PUT', '/account-settings', body).then(function (r) { renderAcct(r); toast('已保存') }).catch(fail) }
  function loadAcct() { return call('GET', '/account-settings').then(renderAcct).catch(fail) }
  $('authForm').onsubmit = function (e) {
    e.preventDefault()
    var a = e.target
    saveAcct({ auth: { registration: a.registration.checked, requireLogin: a.requireLogin.checked, blockAliases: a.blockAliases.checked,
      allowedDomains: lines(a.allowedDomains.value), trialTokens: a.trialTokens.value, trialDays: a.trialDays.value, sessionDays: a.sessionDays.value },
      usageRetentionDays: a.usageRetentionDays.value, appUrl: a.appUrl.value })
  }
  $('turnstileForm').onsubmit = function (e) { e.preventDefault(); saveAcct({ turnstile: { siteKey: e.target.siteKey.value, secretKey: e.target.secretKey.value } }) }
  $('tsOff').onclick = function () { if (confirm('关闭人机验证？登录和发验证码将不再有这层保护。')) saveAcct({ turnstile: { siteKey: '', secretKey: null } }) }
  $('googleForm').onsubmit = function (e) { e.preventDefault(); saveAcct({ google: { clientId: e.target.clientId.value, clientSecret: e.target.clientSecret.value } }) }
  $('gOff').onclick = function () { if (confirm('关闭 Google 登录？')) saveAcct({ google: { clientId: '', clientSecret: null } }) }
  $('smtpForm').onsubmit = function (e) {
    e.preventDefault()
    var m = e.target
    saveAcct({ smtp: { host: m.host.value, port: m.port.value, user: m.user.value, pass: m.pass.value, from: m.from.value, secure: m.secure.checked } })
  }
  $('smtpTest').onclick = function () { call('POST', '/smtp-test', { to: $('smtpTo').value }).then(function (r) { toast(r.message) }).catch(fail) }
  $('stripeForm').onsubmit = function (e) {
    e.preventDefault()
    var p = e.target
    saveAcct({ stripe: { secretKey: p.secretKey.value, webhookSecret: p.webhookSecret.value, card: p.card.checked, alipay: p.alipay.checked, wechat: p.wechat.checked } })
  }
  $('stripeTest').onclick = function () { call('POST', '/stripe-test').then(function (r) { toast(r.message) }).catch(fail) }

  // audit
  var auditPage = 1
  function eventRow(ev) {
    return row([fmt(ev.at), EVENT[ev.type] || ev.type, pill(ev.ok ? '成功' : '失败', ev.ok ? 'ok' : 'bad'), ev.ip, (ev.email ? ev.email + ' ' : '') + (ev.detail || '')],
      ev.user_id ? function () { location.hash = '#/user/' + ev.user_id } : null)
  }
  function renderAudit(r) {
    var bans = r.bans.map(function (b) {
      var un = el('button', { textContent: '解封' })
      un.onclick = function () { call('DELETE', '/ip-bans/' + encodeURIComponent(b.ip)).then(renderAudit).catch(fail) }
      return el('div', {}, [el('div', { className: 'grow' }, [el('code', { textContent: b.ip }), el('div', { className: 'soft', textContent: (b.reason || '') + ' · 到 ' + fmt(b.until) })]), un])
    })
    if (!bans.length) bans.push(el('div', { className: 'soft', textContent: '没有封禁中的 IP' }))
    fill($('aBans'), bans)
    table($('aTop'), ['IP', '失败次数', '涉及邮箱数'], r.topIps.map(function (t) {
      return row([t.ip, t.fails, t.emails], function () { $('aIp').value = t.ip; loadAudit(1) })
    }), '没有登录失败')
    table($('aTable'), ['时间', '事件', '结果', 'IP', '详情'], r.items.map(eventRow))
    pager($('aPager'), r, loadAudit)
  }
  function loadAudit(p) {
    if (p) auditPage = p
    return call('GET', '/auth-events' + qs({ type: $('aType').value, ok: $('aOk').value, ip: $('aIp').value.trim(), page: auditPage })).then(renderAudit).catch(fail)
  }
  $('aSearch').onclick = function () { loadAudit(1) }
  ;['aType', 'aOk'].forEach(function (id) { $(id).onchange = function () { loadAudit(1) } })
  $('banForm').onsubmit = function (e) {
    e.preventDefault()
    call('POST', '/ip-bans', fields(e.target)).then(function (r) { renderAudit(r); e.target.ip.value = ''; toast('已封禁') }).catch(fail)
  }

  /** Loads what the page being shown needs. */
  function onPage(page) {
    if (!sid) return
    var id = (location.hash.match(/^#\\/user\\/(\\d+)/) || [])[1]
    if (page === 'overview') loadOverview().catch(fail)
    else if (page === 'users') loadUsers()
    else if (page === 'user' && id) loadUser(id)
    else if (page === 'usage') loadUsage()
    else if (page === 'payments') loadPayments()
    else if (page === 'plans') loadPlans()
    else if (page === 'signup' || page === 'payment') loadAcct()
    else if (page === 'audit') loadAudit()
    else if (page === 'catalog') loadCatalog()
    else if (page === 'webapp') loadWeb()
  }
`
