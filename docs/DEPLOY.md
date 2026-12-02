# 部署中继服务（手机连接电脑）

中继服务（relay）负责让手机和电脑互相找到对方，并转发**端到端加密**的消息。它看不到对话内容，也不保存 API Key。
同一个服务还托管手机端网页（`/m/`），用户扫码后直接打开。

## 1. 运行

```bash
docker build -f apps/relay/Dockerfile -t aitech-relay .
docker run -d --name aitech-relay --restart unless-stopped \
  -p 127.0.0.1:8090:8090 -v aitech-relay-data:/data \
  -e PUBLIC_URL=https://api.example.com/ctl \
  -e TRUSTED_PROXIES=172.16.0.0/12 \
  -e AUTH_MODE=upstream \
  -e ALLOWED_UPSTREAMS=https://api.example.com \
  aitech-relay
```

不用 Docker 也可以：`pnpm --filter @aitech/relay build && node apps/relay/dist/server.mjs`（只有一个文件）。

## 2. 准入模式（`AUTH_MODE`）

| 模式       | 说明                                                                                                        | 需要的配置                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `open`     | 任何设备都能连接（有限流）。适合个人或内网                                                                  | 无                                                |
| `token`    | 连接时必须提供令牌                                                                                          | `AUTH_TOKEN`                                      |
| `upstream` | 只允许指定服务商的有效 Key 使用：中继会请求 `{base_url}/v1/models` 验证一次（结果缓存 10 分钟，只保存哈希） | `ALLOWED_UPSTREAMS`，逗号分隔（也可以在后台填写） |

自有中转站推荐 `upstream`：只有你的用户能用远程功能，而且不需要和 new-api 做任何对接。

### 管理后台（`/admin`）

中继自带管理页面：`{中继地址}/admin`（比如 `https://api.example.com/ctl/admin`）。准入相关的设置都可以在这里改，不用改环境变量，也不用重启。

**第一次使用**：打开页面后创建管理员账号（用户名 + 密码）。为了防止别人抢先注册，需要填写中继启动日志里的一次性设置码：

```bash
docker logs aitech-relay 2>&1 | grep "setup code"
```

之后用账号密码登录（输错 10 次锁定 15 分钟，登录 12 小时后过期）。后台可以：

- **切换准入模式**：所有人都可以连接 / 仅限令牌 / 仅限服务商用户。立即生效，不再符合条件的连接会被断开。
- **管理访问令牌**：给每个人或每台设备单独建一个令牌，只显示一次；泄露了就单独吊销，使用它的设备会立刻断开。能看到每个令牌的最近使用时间和在线连接数。
- **允许的服务商**（原 `ALLOWED_UPSTREAMS`）和**限流**（原 `MAX_CONNECTIONS_PER_IP`、`MESSAGE_RATE`）。
- **系统设置**：公开地址（原 `PUBLIC_URL`）、可信代理（原 `TRUSTED_PROXIES`）、推送联系方式（原 `VAPID_SUBJECT`），以及停用/启用 `AUTH_TOKEN` 令牌。
- **客户端配置**：网页版和桌面端启动时读取公开接口 `/client-config`，包括添加服务商时预填的 Base URL、顶部公告、是否开放反馈。
- **Cloudflare Access 免密登录**：后台放在 Zero Trust 后面时，填上团队域名、应用的 AUD 标签和允许的邮箱，中继会校验 `Cf-Access-Jwt-Assertion`（签名、签发团队、AUD、有效期），通过就直接进入；密码登录始终保留作为后备。
- **修改管理员用户名和密码**：改完后其它已登录的地方会退出。

说明：

- 上面这些环境变量现在只是初始值；在后台改过之后以后台为准，准入相关保存在 `DATA_DIR/access.json`（密码用 scrypt、令牌用 SHA-256，只存哈希），其它设置保存在 `DATA_DIR/settings.json`。`PORT`、`HOST`、`DATA_DIR`、`MOBILE_DIR` 等启动参数仍然只能用环境变量。
- `AUTH_TOKEN` 的值只能在服务器上修改，后台可以停用它。
- 忘记管理员密码：从 `access.json` 里删掉 `admin` 字段并重启中继，日志里会出现新的设置码（配置了 Access 免密登录的话，忘记密码也能用 Access 进后台，只是改密码仍需旧密码）。

> 后台只管“谁能连上中继”。手机能否控制某台电脑，仍然要在那台电脑上确认配对。

## 3. 和中转站放在同一个域名下（推荐）

桌面端的“自动检测”会尝试 `{base_url}/ctl/info`。在 nginx 里加一段：

```nginx
location /ctl/ {
    proxy_pass http://127.0.0.1:8090/;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 3600s;   # WebSocket 长连接
    proxy_send_timeout 3600s;
}
```

这样：

- 中继地址：`https://api.example.com/ctl`
- 手机网页：`https://api.example.com/ctl/m/`（`PUBLIC_URL` 要设为 `https://api.example.com/ctl`，构建镜像时加 `--build-arg MOBILE_BASE=/ctl/m/`，否则网页资源路径不对，会白屏）

> 手机网页的 Service Worker 和推送通知需要 HTTPS。

## 4. 账号、付费与请求记录

网页版（对话、生图）的数据按账号保存在 relay：对话和消息在 `anydot.db`，图片和上传的文件在对象存储（后台「网页版与存储」里配 R2，默认是 `DATA_DIR/media`）。用户在网页和桌面端看到的模型来自后台「渠道与模型」：渠道是上游地址和 Key，模型指向渠道并设定点数价格；用户和客户端只看到模型。额度统一用**点数**：对话按每千 token、图片按张、视频按秒（视频暂未开放）。

桌面端的数据默认保存在本机。桌面端登录走浏览器：设置里点登录，系统浏览器打开网页版的授权页，网页把一个设备令牌（`adt_…`）交给本机 127.0.0.1 上的一次性端口；这个令牌就是桌面端「AnyDot 默认」服务商的 Key，用 `Authorization: Bearer` 调用 `/llm/v1`，退出登录时在服务器上吊销。

网页版的「AnyDot 默认」服务商默认**必须登录**才能用：用户用邮箱（验证码注册）或 Google 登录，新用户送试用额度；之后按套餐付费。所有配置都在后台，账号、订单、请求记录在 `DATA_DIR/anydot.db`（SQLite），这些设置在 `DATA_DIR/accounts.json`（密钥只写不读，后台只显示末尾几位）。

**上线前在后台依次配置：**

1. **系统设置 → 中继公开地址**：如 `https://anydot.app/ctl`。登录 Cookie 的路径、Google 回调和 Stripe Webhook 地址都从它推出来。网页版和中继必须**同源**（`anydot.app/` 和 `anydot.app/ctl/`），否则浏览器不会带上登录 Cookie。
2. **注册与登录**：
   - 邮箱规则：可以只允许部分域名（如 `qq.com gmail.com 163.com`）、禁止别名（`name+xx@`、Gmail 加点）。无论是否禁止，同一个真实邮箱只能注册一个账号。
   - 试用额度、试用天数、登录有效天数、请求记录保留天数。
   - **Cloudflare Turnstile**：Cloudflare 控制台 → Turnstile 添加站点（域名填 `anydot.app`），把 Site Key 和 Secret Key 填进来。之后登录和发送验证码都要先过人机验证（服务端校验，不能绕过）。
   - **Google 登录**：Google Cloud Console → 凭据 → OAuth 客户端 ID（Web 应用），重定向 URI 填后台显示的 `{公开地址}/auth/google/callback`。
   - **SMTP**：发验证码用，保存后可以发测试邮件。
3. **套餐**：名称、月价、币种（支付宝/微信建议 `cny`）、每月 token 额度、可用模型。
4. **支付**：Stripe Secret Key（建议用受限密钥）+ Webhook。Stripe 后台 → 开发者 → Webhooks 添加端点 `{公开地址}/stripe/webhook`，事件见后台页面的列表；把签名密钥 `whsec_…` 填回来。银行卡走订阅、每月自动扣款；支付宝/微信每次买 1 个月。还要在 Stripe 后台开通 Alipay、WeChat Pay 支付方式，并打开 Customer portal（用户换卡、取消续费）。会员只在 Webhook 验签通过后开通，全额退款会自动收回对应天数。

**防爆破、防撞库：**

- 登录和发验证码要过 Turnstile；所有登录失败统一提示“邮箱或密码不正确”，注册对已存在的邮箱也返回同样的结果（邮件里提醒对方已有账号），不能用来探测邮箱是否注册。
- 同一账号连续输错 5 次锁 15 分钟，之后每 5 次翻倍（最长 24 小时）；同一 IP 15 分钟内失败 10 次暂停登录；同一 IP 1 小时内在 8 个不同账号上登录失败（撞库特征）自动封禁 24 小时。
- 验证码 6 位、10 分钟有效、最多试 5 次；同一邮箱 60 秒 1 封、每天 10 封，每个 IP 每天 20 封，全站每小时 300 封。
- 密码用 scrypt 存储，拒绝常见弱密码；会话令牌、验证码只存哈希。Cookie 是 `HttpOnly; Secure; SameSite=Lax`，所有带 Cookie 的写请求还会校验 `Origin`（防 CSRF）。改密码、停用用户会让其它设备立即退出。
- 后台 **安全日志** 能看到所有登录/注册/验证码事件、失败最多的 IP，可以手动封禁/解封。

> 这些限制都按客户端 IP 计算。中继在 Cloudflare 和 nginx 后面时，nginx 要先把真实 IP 还原出来，再写进 `X-Forwarded-For`，否则所有人会被当成同一个 IP（一个人输错就把所有人锁住）：
>
> ```nginx
> # http {} 里：Cloudflare 的网段（https://www.cloudflare.com/ips/）
> set_real_ip_from 173.245.48.0/20;   # …其余网段照抄
> real_ip_header CF-Connecting-IP;
> ```
>
> 同时把 nginx 到中继的地址加进 **系统设置 → 可信代理**（Docker 下一般是 `172.16.0.0/12`）。

**后台能看到：** 概览（注册数、今日活跃、付费会员、本月收入、今日 token）、用户列表与详情（会员、额度、订单、额度流水、最近请求、登录设备，可停用/解锁/强制下线/加减额度和天数/删除）、请求记录（每次请求的用户、模型、类型、token、耗时、状态，不保存对话内容）、订单、套餐、兑换码（token 加油包或会员天数，一个码只能被一个账号兑换）。

在「注册与登录」里关掉「必须登录」可以回到旧方式（按 IP 免费次数、兑换码直接当 Key）。

本地调试：`MAIL_LOG=1` 让中继把邮件打印到日志而不是发送；网页版用 `RELAY_PROXY=http://127.0.0.1:8090 pnpm --filter @aitech/web dev`，Vite 把 `/ctl` 代理到本地中继，保持同源。

## 5. 其它环境变量

| 变量                     | 默认                     | 说明                                                               |
| ------------------------ | ------------------------ | ------------------------------------------------------------------ |
| `PORT` / `HOST`          | `8090` / `0.0.0.0`       | 监听地址                                                           |
| `DATA_DIR`               | `./data`                 | 保存推送密钥（VAPID）、推送订阅和准入设置                          |
| `MOBILE_DIR`             | 空                       | 手机网页的构建目录；为空则不托管                                   |
| `PUBLIC_URL`             | 空                       | 中继的公网地址，用于生成扫码链接                                   |
| `VAPID_SUBJECT`          | `mailto:admin@localhost` | Web Push 联系方式，建议改成你的邮箱                                |
| `MAX_CONNECTIONS_PER_IP` | `20`                     | 每个 IP 的连接数上限                                               |
| `MESSAGE_RATE`           | `50`                     | 每个连接每秒消息数上限                                             |
| `TRUSTED_PROXIES`        | 空                       | 除本机外还信任哪些反代的 `X-Forwarded-For`（IP 或 CIDR，逗号分隔） |

> 用 Docker 发布端口时，nginx 连进来的地址是 Docker 网桥网关（如 `172.17.0.1`），不是 `127.0.0.1`。这时要设 `TRUSTED_PROXIES=172.16.0.0/12`，否则所有用户会被当成同一个 IP，共用上面的连接数和配对码查询限额。中继只取 `X-Forwarded-For` 的最后一段（反代自己写入的那一段），客户端伪造的前几段不起作用。

## 6. 资源占用

单进程，内存几十 MB。连接空闲时只有心跳；流式输出的增量会在桌面端合并后再发（约每 120ms 一次）。
真正占带宽的只有手机上查看图片（按需拉取），生成的图片和视频不会经过中继。
