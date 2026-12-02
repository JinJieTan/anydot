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

## 4. 其它环境变量

| 变量                     | 默认                     | 说明                                      |
| ------------------------ | ------------------------ | ----------------------------------------- |
| `PORT` / `HOST`          | `8090` / `0.0.0.0`       | 监听地址                                  |
| `DATA_DIR`               | `./data`                 | 保存推送密钥（VAPID）、推送订阅和准入设置 |
| `MOBILE_DIR`             | 空                       | 手机网页的构建目录；为空则不托管          |
| `PUBLIC_URL`             | 空                       | 中继的公网地址，用于生成扫码链接          |
| `VAPID_SUBJECT`          | `mailto:admin@localhost` | Web Push 联系方式，建议改成你的邮箱       |
| `MAX_CONNECTIONS_PER_IP` | `20`                     | 每个 IP 的连接数上限                      |
| `MESSAGE_RATE`           | `50`                     | 每个连接每秒消息数上限                    |
| `TRUSTED_PROXIES`        | 空                       | 除本机外还信任哪些反代的 `X-Forwarded-For`（IP 或 CIDR，逗号分隔） |

> 用 Docker 发布端口时，nginx 连进来的地址是 Docker 网桥网关（如 `172.17.0.1`），不是 `127.0.0.1`。这时要设 `TRUSTED_PROXIES=172.16.0.0/12`，否则所有用户会被当成同一个 IP，共用上面的连接数和配对码查询限额。中继只取 `X-Forwarded-For` 的最后一段（反代自己写入的那一段），客户端伪造的前几段不起作用。

## 5. 资源占用

单进程，内存几十 MB。连接空闲时只有心跳；流式输出的增量会在桌面端合并后再发（约每 120ms 一次）。
真正占带宽的只有手机上查看图片（按需拉取），生成的图片和视频不会经过中继。
