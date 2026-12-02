import {
  CATALOG_NAV,
  CATALOG_NAV_CONFIG,
  CATALOG_SCRIPT,
  CATALOG_SECTIONS,
} from './admin-page-catalog'
import {
  OVERVIEW_STATS,
  USERS_NAV,
  USERS_NAV_CONFIG,
  USERS_NAV_SECURITY,
  USERS_SCRIPT,
  USERS_SECTIONS,
  USERS_STYLE,
} from './admin-page-users'

/** The relay admin page: one self-contained HTML file, no build step. */
export const ADMIN_PAGE = /* html */ `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>AnyDot 管理后台</title>
<style>
  :root { --bg:#f4f1ea; --side:#ebe6dc; --card:#fffdf9; --fg:#2a2620; --soft:#6b645a; --line:#e2dacd; --accent:#c2562f; --accent-soft:#c2562f1a; --warn:#a15c00; --ok:#2f7d4a; }
  @media (prefers-color-scheme: dark) { :root { --bg:#1b1916; --side:#151311; --card:#24211d; --fg:#ece6dc; --soft:#a39b8f; --line:#3a352e; --accent:#e07a50; --accent-soft:#e07a5022; --warn:#e0a24a; --ok:#6cc08b; } }
  * { box-sizing:border-box; }
  html, body { height:100%; }
  body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.6 -apple-system, "PingFang SC", "Helvetica Neue", sans-serif; }
  h1 { font-size:18px; margin:0; }
  h2 { font-size:15px; margin:0 0 12px; }
  .soft { color:var(--soft); }
  .hidden { display:none !important; }
  button, input, textarea, select { font:inherit; }
  input, textarea { width:100%; padding:8px 10px; border:1px solid var(--line); border-radius:8px; background:var(--bg); color:var(--fg); }
  input:focus, textarea:focus { outline:2px solid var(--accent-soft); border-color:var(--accent); }
  textarea { min-height:84px; font-family:ui-monospace, Menlo, monospace; font-size:13px; }
  label.field { display:block; margin-bottom:12px; }
  label.field > span { display:block; margin-bottom:4px; color:var(--soft); }
  label.check { display:flex; gap:8px; align-items:flex-start; margin-bottom:10px; }
  label.check input { width:auto; margin-top:4px; }
  button { padding:7px 14px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--fg); cursor:pointer; white-space:nowrap; }
  button:hover { border-color:var(--soft); }
  button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
  button.danger { color:#c0392b; }
  code { font-family:ui-monospace, Menlo, monospace; font-size:13px; }
  .row { display:flex; gap:8px; align-items:center; }
  .grow { flex:1; min-width:0; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:0 16px; }
  @media (max-width:640px) { .grid2 { grid-template-columns:1fr; } }

  /* auth screens */
  .auth { max-width:400px; margin:12vh auto 0; padding:0 16px; }
  .auth .card { margin-top:16px; }
  .brand { display:flex; gap:10px; align-items:center; font-weight:600; font-size:16px; }
  .dot { width:22px; height:22px; border-radius:50%; background:var(--accent); box-shadow:inset 0 0 0 6px var(--card); border:2px solid var(--accent); }

  /* shell */
  .shell { display:grid; grid-template-columns:232px 1fr; height:100vh; }
  .side { background:var(--side); border-right:1px solid var(--line); display:flex; flex-direction:column; overflow-y:auto; }
  .side .brand { padding:20px 20px 12px; }
  .nav { padding:4px 10px; flex:1; }
  .nav .group { font-size:12px; color:var(--soft); padding:14px 10px 4px; letter-spacing:.05em; }
  .nav a { display:flex; align-items:center; gap:8px; padding:7px 10px; border-radius:8px; color:var(--fg); text-decoration:none; }
  .nav a:hover { background:var(--accent-soft); }
  .nav a.on { background:var(--card); box-shadow:0 0 0 1px var(--line); font-weight:600; }
  .nav a .badge { margin-left:auto; font-size:12px; color:var(--soft); font-weight:normal; }
  .side .foot { padding:12px 20px 16px; border-top:1px solid var(--line); font-size:13px; }
  .side .foot .who { word-break:break-all; }
  .main { overflow-y:auto; display:flex; flex-direction:column; min-width:0; }
  .top { position:sticky; top:0; z-index:2; display:flex; gap:12px; align-items:center; padding:14px 28px; background:var(--bg); border-bottom:1px solid var(--line); }
  .content { padding:24px 28px 64px; max-width:1040px; width:100%; }
  .page > p.lead { margin:0 0 16px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:20px; margin-bottom:16px; }
  .card > h2 + p.soft { margin-top:-6px; }
  @media (max-width:820px) {
    .shell { grid-template-columns:1fr; grid-template-rows:auto 1fr; height:auto; min-height:100vh; }
    .side { flex-direction:row; align-items:center; border-right:0; border-bottom:1px solid var(--line); overflow-x:auto; }
    .side .brand { padding:12px 16px; }
    .nav { display:flex; gap:2px; padding:8px; }
    .nav .group { display:none; }
    .nav a .badge { display:none; }
    .side .foot { display:none; }
    .main { overflow:visible; }
    .top { padding:12px 16px; }
    .content { padding:16px; }
  }

  /* widgets */
  .stats { display:grid; grid-template-columns:repeat(auto-fill, minmax(160px, 1fr)); gap:12px; margin-bottom:16px; }
  .stat { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
  .stat b { display:block; font-size:24px; font-weight:600; }
  .stat span { color:var(--soft); font-size:13px; }
  .modes { display:grid; gap:10px; }
  .mode { display:flex; gap:12px; align-items:flex-start; padding:12px; border:1px solid var(--line); border-radius:10px; cursor:pointer; }
  .mode.on { border-color:var(--accent); box-shadow:0 0 0 1px var(--accent) inset; }
  .mode input { width:auto; margin-top:4px; }
  .mode b { display:block; }
  .list > div { display:flex; gap:12px; align-items:center; padding:10px 0; border-top:1px solid var(--line); }
  .list > div:first-child { border-top:0; }
  .feedback > div { padding:12px 0; border-top:1px solid var(--line); }
  .feedback > div:first-child { border-top:0; }
  .feedback p { margin:0 0 6px; white-space:pre-wrap; word-break:break-word; }
  .secret { margin-top:12px; padding:12px; border-radius:10px; border:1px dashed var(--accent); word-break:break-all; }
  .pill { display:inline-block; padding:0 8px; border-radius:999px; font-size:12px; background:var(--accent-soft); color:var(--accent); }
  .msg { color:var(--warn); }
  .note { margin-top:10px; font-size:13px; }
  .note.ok { color:var(--ok); }
  .note.bad { color:var(--warn); }
  #toast { position:fixed; right:20px; bottom:20px; max-width:360px; padding:10px 14px; border-radius:10px; background:var(--fg); color:var(--bg); box-shadow:0 6px 24px #0003; opacity:0; transform:translateY(8px); transition:.2s; pointer-events:none; z-index:10; }
  #toast.show { opacity:1; transform:none; }
  #toast.bad { background:var(--warn); color:#fff; }
${USERS_STYLE}
</style>
</head>
<body>

<div id="auth" class="auth hidden">
  <div class="brand"><span class="dot"></span>AnyDot 管理后台</div>

  <div id="setup" class="card hidden">
    <h2>创建管理员账号</h2>
    <p class="soft" style="margin-top:0">第一次使用，请设置管理员账号。设置码在中继的启动日志里（<code>docker logs anydot-relay</code>），用来确认你是服务器的主人。</p>
    <form id="setupForm">
      <label class="field"><span>设置码</span><input name="code" autocomplete="off" required></label>
      <label class="field"><span>用户名</span><input name="username" autocomplete="username" required></label>
      <label class="field"><span>密码（至少 8 位）</span><input name="password" type="password" autocomplete="new-password" required></label>
      <label class="field"><span>确认密码</span><input name="confirm" type="password" autocomplete="new-password" required></label>
      <button class="primary">创建并登录</button>
    </form>
  </div>

  <div id="login" class="card hidden">
    <h2>登录</h2>
    <div id="accessBox" class="hidden" style="margin-bottom:16px">
      <button id="accessLogin" class="primary" type="button" style="width:100%">通过 Cloudflare Access 登录</button>
      <p class="soft" style="margin:8px 0 0;font-size:13px">已经通过 Zero Trust 验证的允许邮箱可以免密进入；不行时用下面的密码登录。</p>
    </div>
    <form id="loginForm">
      <label class="field"><span>用户名</span><input name="username" autocomplete="username" required></label>
      <label class="field"><span>密码</span><input name="password" type="password" autocomplete="current-password" required></label>
      <button class="primary">登录</button>
    </form>
  </div>
  <p id="authMsg" class="msg"></p>
</div>

<div id="app" class="shell hidden">
  <aside class="side">
    <div class="brand"><span class="dot"></span>AnyDot</div>
    <nav class="nav" id="nav">
      <div class="group">运营</div>
      <a href="#/overview" data-page="overview">概览</a>
${USERS_NAV}${CATALOG_NAV}      <a href="#/llm" data-page="llm">默认服务商</a>
      <a href="#/codes" data-page="codes">兑换码<span class="badge" id="navCodes"></span></a>
      <a href="#/feedback" data-page="feedback">用户反馈<span class="badge" id="navFeedback"></span></a>
      <div class="group">接入</div>
      <a href="#/access" data-page="access">准入与令牌</a>
      <a href="#/limits" data-page="limits">限流</a>
      <div class="group">配置</div>
      <a href="#/client" data-page="client">客户端配置</a>
${USERS_NAV_CONFIG}${CATALOG_NAV_CONFIG}      <a href="#/system" data-page="system">系统设置</a>
      <div class="group">安全</div>
      <a href="#/security" data-page="security">后台登录</a>
${USERS_NAV_SECURITY}    </nav>
    <div class="foot">
      <div class="who" id="who"></div>
      <div class="soft" id="version"></div>
    </div>
  </aside>

  <div class="main">
    <header class="top">
      <h1 id="pageTitle"></h1>
      <span class="grow"></span>
      <button id="refresh">刷新</button>
      <button id="logout">退出</button>
    </header>

    <div class="content">

      <section class="page" data-page="overview" data-title="概览">
${OVERVIEW_STATS}        <div class="stats">
          <div class="stat"><b id="sDesktops">0</b><span>在线电脑</span></div>
          <div class="stat"><b id="sMobiles">0</b><span>在线手机</span></div>
          <div class="stat"><b id="sLlmReq">0</b><span>今日默认服务商请求</span></div>
          <div class="stat"><b id="sLlmIps">0</b><span>今日使用 IP</span></div>
          <div class="stat"><b id="sLlmRej">0</b><span>今日拒绝</span></div>
          <div class="stat"><b id="sCodes">0</b><span>启用的兑换码</span></div>
          <div class="stat"><b id="sFeedback">0</b><span>用户反馈</span></div>
          <div class="stat"><b id="sMode">-</b><span>准入模式</span></div>
        </div>
        <div class="card">
          <div class="row"><h2 style="margin:0">最近反馈</h2><span class="grow"></span><a href="#/feedback" class="soft">全部</a></div>
          <div class="feedback" id="recentFeedback" style="margin-top:8px"></div>
        </div>
      </section>

      <section class="page" data-page="llm" data-title="默认服务商">
        <p class="lead soft">网页版内置的「AnyDot 默认」服务商走这里：浏览器请求 <code>/llm/v1</code>，中继换上下面的 Key 转发，Key 不会发到浏览器。建议用一个有总额度上限的专用令牌。<span id="llmToday"></span></p>
        <form id="llmForm">
          <div class="card">
            <h2>开关</h2>
            <label class="check"><input name="enabled" type="checkbox"><span>开放给网页版用户</span></label>
            <label class="check"><input name="allowDesktop" type="checkbox"><span>同时开放给桌面端<br><span class="soft">桌面端会自动添加「AnyDot 默认」；关闭时只认 anydot.app 网页发来的请求（脚本可以伪装，主要靠次数限制和令牌额度兜底）</span></span></label>
            <label class="check" style="margin-bottom:0"><input name="requireCode" type="checkbox"><span>必须使用兑换码（仅在关闭「必须登录」时有效）<br><span class="soft">勾选后没有兑换码的用户不能用默认服务；不勾选时没有兑换码也能按 IP 次数免费用。开启账号登录后，额度按账号计算，见 用户 和 套餐</span></span></label>
          </div>
          <div class="card">
            <h2>上游</h2>
            <label class="field"><span>服务商 Base URL</span><input name="baseUrl" placeholder="https://aitechflux.com/v1"></label>
            <label class="field"><span>API Key <span id="llmKeyHint"></span></span><input name="apiKey" type="password" autocomplete="off" placeholder="留空则不修改"></label>
            <label class="field" style="margin-bottom:0"><span>允许的模型（空格或换行分隔，留空表示不限）</span><textarea name="models" placeholder="gpt-5-mini claude-haiku-4-5"></textarea></label>
          </div>
          <div class="card">
            <h2>额度与限制</h2>
            <div class="grid2">
              <label class="field"><span>每个 IP 每分钟最多请求</span><input name="perMinute" type="number" min="1" required></label>
              <label class="field"><span>每个 IP 每天最多请求</span><input name="perDay" type="number" min="1" required></label>
              <label class="field"><span>每次输入上限（token，含整段对话历史和附件，按字数估算）</span><input name="maxInputTokens" type="number" min="1" required></label>
              <label class="field"><span>每次输出上限（token，含思考；超过就停）</span><input name="maxOutputTokens" type="number" min="1" required></label>
            </div>
            <button class="primary">保存</button>
          </div>
        </form>
      </section>

      <section class="page" data-page="codes" data-title="兑换码">
        <p class="lead soft">开启账号登录后，用户在右上角账号里兑换：token 码加到账号的加油包，天数码开通对应套餐的会员；一个码只能被一个账号兑换。以下是关闭登录时的旧方式：用户在网页版右上角输入兑换码后，就用这个码调用默认服务商，每次请求的输入+输出 token 从额度里扣。用码的请求不受“每个 IP 每天”次数限制，每分钟次数按码单独算。停用后立即生效。</p>
        <div class="card">
          <h2>生成兑换码</h2>
          <form id="codeForm" class="grid2">
            <label class="field"><span>类型</span><select name="kind" id="codeKind"><option value="tokens">token 加油包</option><option value="days">会员天数</option></select></label>
            <label class="field" id="codeQuota"><span>额度（token）</span><input name="quota" type="number" min="1" value="1000000"></label>
            <label class="field hidden" id="codeDays"><span>天数</span><input name="days" type="number" min="1" value="30"></label>
            <label class="field hidden" id="codePlan"><span>套餐</span><select name="planId" id="codePlanSel"></select></label>
            <label class="field"><span>生成数量</span><input name="count" type="number" min="1" max="100" value="1" required></label>
            <label class="field" style="grid-column:1/-1"><span>备注（发给谁）</span><input name="label" maxlength="60" placeholder="比如：小王、活动赠送"></label>
            <div style="grid-column:1/-1"><button class="primary">生成</button></div>
          </form>
          <div id="newCodes" class="secret hidden">
            <div>新生成的兑换码：</div>
            <code id="newCodesValue" style="white-space:pre-wrap"></code>
            <div class="row" style="margin-top:8px"><button id="copyCodes" type="button">复制</button><button id="hideCodes" type="button">收起</button></div>
          </div>
        </div>
        <div class="card">
          <div class="row"><h2 style="margin:0">全部兑换码</h2><span class="grow"></span><span class="soft" id="codeCount"></span></div>
          <input id="codeFilter" placeholder="搜索兑换码或备注" style="margin-top:12px">
          <div class="list" id="codes" style="margin-top:4px"></div>
        </div>
      </section>

      <section class="page" data-page="feedback" data-title="用户反馈">
        <p class="lead soft">桌面端和网页版“反馈”按钮提交的内容，最近的在最上面。可以在 客户端配置 里关闭反馈入口。</p>
        <div class="card"><div class="feedback" id="feedback"></div></div>
      </section>

      <section class="page" data-page="access" data-title="准入与令牌">
        <p class="lead soft">管理谁可以连接中继。内容是端到端加密的，中继看不到对话；手机能否控制某台电脑，仍需要在那台电脑上确认配对。</p>
        <div class="card">
          <h2>准入模式</h2>
          <div class="modes" id="modes"></div>
          <p class="soft" style="margin-bottom:0">切换后立即生效，不再符合条件的连接会被断开。</p>
        </div>
        <div class="card">
          <h2>访问令牌</h2>
          <p class="soft">“仅限令牌”模式下，设备需要在 设置 → 手机连接（电脑）或 设置（手机）里填写其中一个令牌。建议每人一个，泄露了就单独吊销。</p>
          <form id="createForm" class="row">
            <input name="name" placeholder="令牌名称，比如：我的 MacBook、小王" maxlength="60">
            <button class="primary">新建令牌</button>
          </form>
          <div id="secret" class="secret hidden">
            <div>新令牌（只显示这一次，请马上复制）：</div>
            <code id="secretValue"></code>
            <div class="row" style="margin-top:8px"><button id="copy" type="button">复制</button><button id="hideSecret" type="button">我已保存</button></div>
          </div>
          <div class="list" id="tokens" style="margin-top:12px"></div>
        </div>
        <div class="card">
          <h2>允许的服务商</h2>
          <p class="soft">“仅限服务商用户”模式下，设备用这些服务商的有效 API Key 验证身份（中继会请求一次 <code>/v1/models</code>，不保存 Key）。每行一个 Base URL。</p>
          <form id="upstreamForm">
            <textarea name="upstreams" placeholder="https://api.example.com"></textarea>
            <div class="row" style="margin-top:8px"><button class="primary">保存</button></div>
          </form>
        </div>
      </section>

      <section class="page" data-page="limits" data-title="限流">
        <div class="card">
          <h2>连接限流</h2>
          <form id="limitsForm">
            <div class="grid2">
              <label class="field"><span>每个 IP 最多连接数</span><input name="maxConnectionsPerIp" type="number" min="1" max="10000" required></label>
              <label class="field"><span>每个连接每秒最多消息数</span><input name="messageRate" type="number" min="1" max="10000" required></label>
            </div>
            <button class="primary">保存</button>
          </form>
        </div>
      </section>

      <section class="page" data-page="client" data-title="客户端配置">
        <p class="lead soft">网页版和桌面端启动时从 <code>/client-config</code> 读取这些设置，改了不用发版。这个接口是公开的，不要放任何密钥。</p>
        <form id="clientForm">
          <div class="card">
            <h2>服务商</h2>
            <label class="field" style="margin-bottom:0"><span>添加服务商时预填的 Base URL</span><input name="recommendedBaseUrl" placeholder="https://aitechflux.com/v1"></label>
          </div>
          <div class="card">
            <h2>公告</h2>
            <label class="field"><span>显示在应用顶部的公告（留空则不显示，最多 500 字）</span><textarea name="announcement" maxlength="500" style="font-family:inherit;font-size:14px"></textarea></label>
            <label class="check" style="margin-bottom:0"><input name="feedbackEnabled" type="checkbox"><span>显示“反馈”按钮并接收反馈</span></label>
          </div>
          <button class="primary">保存</button>
        </form>
      </section>

      <section class="page" data-page="system" data-title="系统设置">
        <p class="lead soft">这里的设置一旦保存，就覆盖服务器环境变量里的同名设置，立即生效、不用重启。端口、数据目录等启动参数仍在服务器上配置。</p>
        <form id="systemForm">
          <div class="card">
            <h2>网络</h2>
            <label class="field"><span>中继公开地址（PUBLIC_URL，用于手机网页链接和识别网页版请求）</span><input name="publicUrl" placeholder="https://anydot.app/ctl"></label>
            <label class="field" style="margin-bottom:0"><span>可信代理（TRUSTED_PROXIES，每行一个 IP 或 CIDR；只有它们转发的 X-Forwarded-For 会被当作真实 IP，本机总是可信）</span><textarea name="trustedProxies" placeholder="172.17.0.1"></textarea></label>
          </div>
          <div class="card">
            <h2>推送</h2>
            <label class="field" style="margin-bottom:0"><span>Web Push 联系方式（VAPID_SUBJECT）</span><input name="vapidSubject" placeholder="mailto:admin@example.com"></label>
          </div>
          <button class="primary">保存</button>
        </form>
        <div class="card" id="envTokenCard" style="margin-top:16px">
          <h2>服务器默认令牌</h2>
          <p class="soft" id="envTokenText"></p>
          <button id="envTokenToggle" type="button"></button>
        </div>
      </section>

      <section class="page" data-page="security" data-title="后台登录">
        <div class="card">
          <h2>Cloudflare Access 免密登录</h2>
          <p class="soft">后台已在 Zero Trust 后面时，中继校验 Cloudflare 加的 <code>Cf-Access-Jwt-Assertion</code>（签名、团队、AUD、有效期），邮箱在下面名单里就直接进入。密码登录始终保留作为后备。团队域名和 AUD 在 Zero Trust → Access → Applications → 这个应用的 Overview 里。</p>
          <form id="accessForm">
            <div class="grid2">
              <label class="field"><span>团队域名</span><input name="teamDomain" placeholder="myteam.cloudflareaccess.com"></label>
              <label class="field"><span>Application Audience (AUD) 标签</span><input name="aud" placeholder="64 位十六进制" autocomplete="off"></label>
            </div>
            <label class="field"><span>允许的邮箱（每行一个）</span><textarea name="emails" placeholder="me@example.com"></textarea></label>
            <div class="row"><button class="primary">保存</button><button type="button" id="accessOff">关闭免密登录</button></div>
            <div id="accessNote" class="note"></div>
          </form>
        </div>
        <div class="card">
          <h2>管理员账号</h2>
          <form id="accountForm">
            <div class="grid2">
              <label class="field"><span>用户名</span><input name="username" autocomplete="username"></label>
              <label class="field"><span>当前密码</span><input name="current" type="password" autocomplete="current-password" required></label>
              <label class="field"><span>新密码（至少 8 位）</span><input name="password" type="password" autocomplete="new-password" required></label>
              <label class="field"><span>确认新密码</span><input name="confirm" type="password" autocomplete="new-password" required></label>
            </div>
            <button class="primary">修改</button>
            <span class="soft">修改后其它已登录的地方会退出。</span>
          </form>
        </div>
      </section>

${USERS_SECTIONS}${CATALOG_SECTIONS}
    </div>
  </div>
</div>
<div id="toast"></div>

<script>
(function () {
  var api = location.pathname.replace(/\\/admin\\/?$/, '') + '/admin/api'
  var sid = sessionStorage.getItem('adminSession') || ''
  var MODES = {
    open: ['所有人都可以连接', '任何设备都能连上中继（有限流）。手机仍要在电脑上确认配对才能控制它。'],
    token: ['仅限令牌', '只有持有访问令牌的设备才能连接。'],
    upstream: ['仅限服务商用户', '只有持有允许服务商有效 API Key 的设备才能连接。'],
  }
  var MODE_SHORT = { open: '开放', token: '令牌', upstream: '服务商' }
  var $ = function (id) { return document.getElementById(id) }
  var fmt = function (t) { return t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '从未' }
  var num = function (n) { return Number(n).toLocaleString('zh-CN') }
  var lines = function (v) { return v.split(/[\\s,]+/).filter(Boolean) }
  var el = function (tag, props, kids) {
    var e = document.createElement(tag)
    for (var k in props || {}) e[k] = props[k]
    ;(kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== '') e.append(c) })
    return e
  }
  var fill = function (box, rows) { box.replaceChildren.apply(box, rows) }
  var fields = function (form) {
    var o = {}
    new FormData(form).forEach(function (v, k) { o[k] = v })
    return o
  }

  var toastTimer
  function toast(text, bad) {
    var t = $('toast')
    t.textContent = text
    t.className = 'show' + (bad ? ' bad' : '')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { t.className = '' }, bad ? 5000 : 2200)
  }
  function fail(e) { toast(e.message, true) }
  function saved(s) { render(s); toast('已保存') }

  function call(method, path, body) {
    return fetch(api + path, {
      method: method,
      headers: { Authorization: 'Bearer ' + sid, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().then(function (j) {
        if (r.status === 401 && sid) { show('login', j.error); throw new Error(j.error) }
        if (!r.ok) throw new Error(j.error || r.statusText)
        return j
      })
    })
  }

  // ── views and routing ──
  var status = { setup: false, accessLogin: false }
  function show(view, message) {
    if (view !== 'app') { sid = ''; sessionStorage.removeItem('adminSession') }
    $('app').classList.toggle('hidden', view !== 'app')
    $('auth').classList.toggle('hidden', view === 'app')
    $('setup').classList.toggle('hidden', view !== 'setup')
    $('login').classList.toggle('hidden', view !== 'login')
    $('accessBox').classList.toggle('hidden', !status.accessLogin)
    $('authMsg').textContent = message || ''
  }
  function route() {
    var page = (location.hash.match(/^#\\/(\\w+)/) || [])[1]
    if (!document.querySelector('.page[data-page="' + page + '"]')) page = 'overview'
    document.querySelectorAll('.page').forEach(function (p) { p.classList.toggle('hidden', p.dataset.page !== page) })
    document.querySelectorAll('#nav a').forEach(function (a) { a.classList.toggle('on', a.dataset.page === page) })
    var cur = document.querySelector('.page[data-page="' + page + '"]')
    $('pageTitle').textContent = cur.dataset.title
    document.title = cur.dataset.title + ' · AnyDot 管理后台'
    document.querySelector('.main').scrollTop = 0
    onPage(page)
  }
  window.onhashchange = route

  function enter(r) {
    sid = r.session
    sessionStorage.setItem('adminSession', sid)
    sessionStorage.removeItem('noAutoAccess')
    show('app')
    route()
    render(r.state)
    loadFeedback()
    loadCodes()
  }
  function load() {
    return call('GET', '/state').then(function (s) { show('app'); route(); render(s); loadFeedback(); loadCodes() })
  }

  // ── state ──
  var current
  function render(s) {
    current = s
    $('who').textContent = s.accessEmail ? s.accessEmail + '（Access）' : s.username
    $('version').textContent = s.version ? '中继 v' + s.version : ''
    var d = s.defaultLlm
    $('sDesktops').textContent = s.online.desktops
    $('sMobiles').textContent = s.online.mobiles
    $('sLlmReq').textContent = num(d.today.requests)
    $('sLlmIps').textContent = num(d.today.ips)
    $('sLlmRej').textContent = num(d.today.rejected)
    $('sMode').textContent = MODE_SHORT[s.mode] || s.mode

    // access
    fill($('modes'), Object.keys(MODES).map(function (m) {
      var radio = el('input', { type: 'radio', name: 'mode', checked: s.mode === m })
      radio.onchange = function () {
        if (m !== 'open' && !confirm('切换后，不符合条件的设备会立即断开，确定吗？')) return render(s)
        call('PUT', '/mode', { mode: m }).then(saved).catch(function (e) { fail(e); render(s) })
      }
      return el('label', { className: 'mode' + (s.mode === m ? ' on' : '') }, [
        radio, el('div', {}, [el('b', { textContent: MODES[m][0] }), el('span', { className: 'soft', textContent: MODES[m][1] })]),
      ])
    }))
    var rows = s.tokens.map(function (t) {
      var del = el('button', { className: 'danger', textContent: '吊销' })
      del.onclick = function () {
        if (!confirm('吊销「' + t.name + '」？使用它的设备会立即断开。')) return
        call('DELETE', '/tokens/' + encodeURIComponent(t.id)).then(render).catch(fail)
      }
      return el('div', {}, [
        el('div', { className: 'grow' }, [
          el('div', { textContent: t.name }),
          el('div', { className: 'soft' }, [el('code', { textContent: t.prefix + '…' }),
            ' · 创建于 ' + fmt(t.createdAt) + ' · 最近使用 ' + fmt(t.lastUsedAt) + ' · 在线连接 ' + t.connections]),
        ]),
        del,
      ])
    })
    if (s.hasEnvToken) rows.unshift(el('div', {}, [el('div', { className: 'grow' }, [
      el('div', { textContent: '服务器默认令牌' }),
      el('div', { className: 'soft', textContent: '来自环境变量 AUTH_TOKEN，可在 系统设置 里停用' }),
    ])]))
    if (!rows.length) rows.push(el('div', { className: 'soft', textContent: '还没有访问令牌' }))
    fill($('tokens'), rows)
    $('upstreamForm').upstreams.value = s.upstreams.join('\\n')
    $('limitsForm').maxConnectionsPerIp.value = s.limits.maxConnectionsPerIp
    $('limitsForm').messageRate.value = s.limits.messageRate

    // default provider
    var lf = $('llmForm')
    lf.enabled.checked = d.enabled
    lf.allowDesktop.checked = d.allowDesktop
    lf.requireCode.checked = d.requireCode
    lf.baseUrl.value = d.baseUrl
    lf.apiKey.value = ''
    lf.models.value = d.models.join('\\n')
    lf.perMinute.value = d.perMinute
    lf.perDay.value = d.perDay
    lf.maxInputTokens.value = d.maxInputTokens
    lf.maxOutputTokens.value = d.maxOutputTokens
    $('llmKeyHint').textContent = d.hasKey ? '（当前 ' + d.keyHint + '）' : '（未设置）'
    $('llmToday').textContent = ' 今天 ' + num(d.today.requests) + ' 次请求 · ' + num(d.today.ips) + ' 个 IP · 拒绝 ' + num(d.today.rejected) + ' 次。'

    // settings
    var st = s.settings
    var cf = $('clientForm')
    cf.recommendedBaseUrl.value = st.client.recommendedBaseUrl
    cf.announcement.value = st.client.announcement
    cf.feedbackEnabled.checked = st.client.feedbackEnabled
    var sf = $('systemForm')
    sf.publicUrl.value = st.publicUrl
    sf.trustedProxies.value = st.trustedProxies.join('\\n')
    sf.vapidSubject.value = st.vapidSubject
    $('envTokenCard').classList.toggle('hidden', !s.envTokenConfigured)
    $('envTokenText').textContent = s.hasEnvToken
      ? '环境变量 AUTH_TOKEN 设置的令牌当前有效，持有它的设备可以在“仅限令牌”模式下连接。令牌本身只能在服务器上改。'
      : '环境变量 AUTH_TOKEN 设置的令牌已停用，持有它的设备不能再用它连接。'
    $('envTokenToggle').textContent = s.hasEnvToken ? '停用' : '启用'
    $('envTokenToggle').className = s.hasEnvToken ? 'danger' : ''
    var af = $('accessForm')
    af.teamDomain.value = st.cfAccess.teamDomain
    af.aud.value = st.cfAccess.aud
    af.emails.value = st.cfAccess.emails.join('\\n')
    $('accessOff').classList.toggle('hidden', !st.cfAccess.teamDomain)
    $('accountForm').username.value = s.username
  }

  // ── feedback ──
  function feedbackRows(items, withDelete) {
    return items.map(function (f) {
      var meta = [fmt(f.createdAt), f.version && ('v' + f.version), f.platform, f.contact && ('联系方式：' + f.contact)]
        .filter(Boolean).join(' · ')
      var del = null
      if (withDelete) {
        del = el('button', { className: 'danger', textContent: '删除' })
        del.onclick = function () {
          if (!confirm('删除这条反馈？')) return
          call('DELETE', '/feedback/' + encodeURIComponent(f.id)).then(renderFeedback).catch(fail)
        }
      }
      return el('div', {}, [
        el('p', { textContent: f.message }),
        el('div', { className: 'row' }, [el('span', { className: 'soft grow', textContent: meta }), del]),
      ])
    })
  }
  function renderFeedback(r) {
    var n = r.items.length
    $('navFeedback').textContent = n || ''
    $('sFeedback').textContent = n
    var rows = feedbackRows(r.items, true)
    if (!rows.length) rows.push(el('div', { className: 'soft', textContent: '还没有反馈' }))
    fill($('feedback'), rows)
    var recent = feedbackRows(r.items.slice(0, 3), false)
    if (!recent.length) recent.push(el('div', { className: 'soft', textContent: '还没有反馈' }))
    fill($('recentFeedback'), recent)
  }
  function loadFeedback() { return call('GET', '/feedback').then(renderFeedback).catch(fail) }

  // ── redeem codes ──
  var codeItems = []
  var dash = function (c) { return c.replace(/(.{4})(?=.)/g, '$1-') }
  function renderCodes(r) {
    if (r) codeItems = r.items
    var q = $('codeFilter').value.trim().toUpperCase().replace(/-/g, '')
    var list = codeItems.filter(function (c) { return !q || c.code.indexOf(q) >= 0 || c.label.toUpperCase().indexOf(q) >= 0 })
    var on = codeItems.filter(function (c) { return c.enabled }).length
    $('codeCount').textContent = codeItems.length ? codeItems.length + ' 个 · 启用 ' + on : ''
    $('navCodes').textContent = codeItems.length || ''
    $('sCodes').textContent = on
    var put = function (c, patch) {
      return call('PUT', '/redeem-codes/' + c.code, patch).then(renderCodes).catch(fail)
    }
    var rows = list.map(function (c) {
      var toggle = el('button', { textContent: c.enabled ? '停用' : '启用' })
      toggle.onclick = function () { put(c, { enabled: !c.enabled }) }
      var quota = el('button', { textContent: '改额度' })
      quota.onclick = function () {
        var v = prompt('新的总额度（token），当前已用 ' + num(c.used), String(c.quota))
        if (v) put(c, { quota: v.replace(/[,\\s]/g, '') })
      }
      var reset = el('button', { textContent: '清零' })
      reset.onclick = function () { if (confirm('把已用量清零？')) put(c, { resetUsage: true }) }
      var del = el('button', { className: 'danger', textContent: '删除' })
      del.onclick = function () {
        if (!confirm('删除兑换码 ' + dash(c.code) + '？正在用它的用户会立即无法使用。')) return
        call('DELETE', '/redeem-codes/' + c.code).then(renderCodes).catch(fail)
      }
      var left = Math.max(0, c.quota - c.used)
      var state = !c.enabled ? '已停用' : c.redeemedBy ? '已兑换到账号 #' + c.redeemedBy : left <= 0 ? '额度用完' : c.redeemedAt ? '使用中' : '未兑换'
      if (c.kind === 'days') {
        return el('div', { style: c.enabled ? '' : 'opacity:.6' }, [
          el('div', { className: 'grow' }, [
            el('div', {}, [el('code', { textContent: dash(c.code) }), c.label ? '  ' + c.label + '  ' : '  ', el('span', { className: 'pill', textContent: c.redeemedBy ? state : !c.enabled ? '已停用' : '未兑换' })]),
            el('div', { className: 'soft', textContent: '会员 ' + c.days + ' 天 · 创建于 ' + fmt(c.createdAt) + ' · 兑换 ' + fmt(c.redeemedAt) }),
          ]),
          el('div', { className: 'row' }, [toggle, del]),
        ])
      }
      return el('div', { style: c.enabled ? '' : 'opacity:.6' }, [
        el('div', { className: 'grow' }, [
          el('div', {}, [el('code', { textContent: dash(c.code) }), c.label ? '  ' + c.label + '  ' : '  ', el('span', { className: 'pill', textContent: state })]),
          el('div', { className: 'soft', textContent: '已用 ' + num(c.used) + ' / ' + num(c.quota) + '（剩 ' + num(left) + '）· ' + c.requests + ' 次请求 · 兑换 ' + fmt(c.redeemedAt) + ' · 最近使用 ' + fmt(c.lastUsedAt) }),
        ]),
        el('div', { className: 'row', style: 'flex-wrap:wrap;justify-content:flex-end' }, [toggle, quota, reset, del]),
      ])
    })
    if (!rows.length) rows.push(el('div', { className: 'soft', textContent: codeItems.length ? '没有匹配的兑换码' : '还没有兑换码' }))
    fill($('codes'), rows)
  }
  function loadCodes() { return call('GET', '/redeem-codes').then(renderCodes).catch(fail) }

  // ── auth ──
  function accessLogin(quiet) {
    return fetch(api + '/access-login', { method: 'POST' }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.error || r.statusText)
        enter(j)
      })
    }).catch(function (e) { show('login', quiet ? '' : 'Access 登录失败：' + e.message) })
  }
  $('accessLogin').onclick = function () { accessLogin(false) }
  $('setupForm').onsubmit = function (e) {
    e.preventDefault()
    var f = fields(e.target)
    if (f.password !== f.confirm) return show('setup', '两次输入的密码不一致')
    call('POST', '/setup', f).then(function (r) { e.target.reset(); enter(r) })
      .catch(function (err) { $('authMsg').textContent = err.message })
  }
  $('loginForm').onsubmit = function (e) {
    e.preventDefault()
    call('POST', '/login', fields(e.target)).then(function (r) { e.target.reset(); enter(r) })
      .catch(function (err) { $('authMsg').textContent = err.message })
  }
  $('logout').onclick = function () {
    sessionStorage.setItem('noAutoAccess', '1')
    call('POST', '/logout').catch(function () {}).then(function () { show('login') })
  }
  $('refresh').onclick = function () { load().then(function () { toast('已刷新') }).catch(fail) }

  // ── forms ──
  $('createForm').onsubmit = function (e) {
    e.preventDefault()
    call('POST', '/tokens', fields(e.target)).then(function (r) {
      e.target.reset()
      $('secretValue').textContent = r.token
      $('secret').classList.remove('hidden')
      render(r.state)
    }).catch(fail)
  }
  $('copy').onclick = function () { navigator.clipboard.writeText($('secretValue').textContent).then(function () { toast('已复制') }) }
  $('hideSecret').onclick = function () { $('secretValue').textContent = ''; $('secret').classList.add('hidden') }
  $('upstreamForm').onsubmit = function (e) {
    e.preventDefault()
    call('PUT', '/upstreams', { upstreams: lines(e.target.upstreams.value) }).then(saved).catch(fail)
  }
  $('limitsForm').onsubmit = function (e) {
    e.preventDefault()
    call('PUT', '/limits', fields(e.target)).then(saved).catch(fail)
  }
  $('llmForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    call('PUT', '/default-llm', {
      enabled: f.enabled.checked,
      allowDesktop: f.allowDesktop.checked,
      requireCode: f.requireCode.checked,
      baseUrl: f.baseUrl.value,
      apiKey: f.apiKey.value,
      models: lines(f.models.value),
      perMinute: f.perMinute.value,
      perDay: f.perDay.value,
      maxInputTokens: f.maxInputTokens.value,
      maxOutputTokens: f.maxOutputTokens.value,
    }).then(saved).catch(fail)
  }
  $('codeKind').onchange = function () {
    var days = $('codeKind').value === 'days'
    $('codeQuota').classList.toggle('hidden', days)
    $('codeDays').classList.toggle('hidden', !days)
    $('codePlan').classList.toggle('hidden', !days)
    if (days) call('GET', '/plans').then(function (r) {
      fill($('codePlanSel'), r.items.map(function (p) { return el('option', { value: p.id, textContent: p.name + (p.active ? '' : '（已下架）') }) }))
    }).catch(fail)
  }
  $('codeForm').onsubmit = function (e) {
    e.preventDefault()
    call('POST', '/redeem-codes', fields(e.target)).then(function (r) {
      $('newCodesValue').textContent = r.created.map(dash).join('\\n')
      $('newCodes').classList.remove('hidden')
      e.target.label.value = ''
      renderCodes(r)
    }).catch(fail)
  }
  $('codeFilter').oninput = function () { renderCodes() }
  $('copyCodes').onclick = function () { navigator.clipboard.writeText($('newCodesValue').textContent).then(function () { toast('已复制') }) }
  $('hideCodes').onclick = function () { $('newCodes').classList.add('hidden') }
  $('clientForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    call('PUT', '/settings', { client: {
      recommendedBaseUrl: f.recommendedBaseUrl.value,
      announcement: f.announcement.value,
      feedbackEnabled: f.feedbackEnabled.checked,
    } }).then(saved).catch(fail)
  }
  $('systemForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    call('PUT', '/settings', {
      publicUrl: f.publicUrl.value,
      trustedProxies: lines(f.trustedProxies.value),
      vapidSubject: f.vapidSubject.value,
    }).then(saved).catch(fail)
  }
  $('envTokenToggle').onclick = function () {
    var enable = !current.hasEnvToken
    if (!enable && !confirm('停用服务器默认令牌？用它连接的设备会立即断开。')) return
    call('PUT', '/env-token', { enabled: enable }).then(saved).catch(fail)
  }
  function saveAccess(cfAccess) {
    call('PUT', '/settings', { cfAccess: cfAccess }).then(function (r) {
      saved(r)
      var note = $('accessNote')
      note.textContent = r.accessCheck || (cfAccess.teamDomain ? '' : '已关闭免密登录，只能用密码登录。')
      note.className = 'note ' + (r.accessCheck && r.accessCheck.indexOf('已验证') !== 0 ? 'bad' : 'ok')
    }).catch(fail)
  }
  $('accessForm').onsubmit = function (e) {
    e.preventDefault()
    var f = e.target
    saveAccess({ teamDomain: f.teamDomain.value, aud: f.aud.value, emails: lines(f.emails.value) })
  }
  $('accessOff').onclick = function () {
    if (confirm('关闭 Access 免密登录？之后只能用用户名密码登录。')) saveAccess({ teamDomain: '', aud: '', emails: [] })
  }
  $('accountForm').onsubmit = function (e) {
    e.preventDefault()
    var f = fields(e.target)
    if (f.password !== f.confirm) return fail(new Error('两次输入的新密码不一致'))
    call('PUT', '/account', f).then(function (r) {
      e.target.reset()
      enter(r)
      toast('管理员账号已更新')
    }).catch(fail)
  }

${USERS_SCRIPT}
${CATALOG_SCRIPT}

  // ── start ──
  fetch(api + '/status').then(function (r) { return r.json() }).then(function (st) {
    status = st
    if (st.setup) return show('setup')
    if (sid) return load().catch(function () { if (st.accessLogin) return accessLogin(true); show('login') })
    if (st.accessLogin && !sessionStorage.getItem('noAutoAccess')) return accessLogin(true)
    show('login')
  })
})()
</script>
</body>
</html>
`
