# AnyDot 网页版

轻量的在线版：登录后对话、生图。对话、消息、生成的图片都保存在账号里（relay 的数据库和 R2），换设备登录就能看到。没有本地数据库、不填 API Key、不能添加自己的服务商；写代码、终端、电脑操作、MCP、定时任务这些需要本机的能力在桌面端（数据默认保存在本机）。

网页版和桌面端的代码完全分开：这个目录不引用 `apps/desktop`，只通过 relay 的接口工作。

## 结构

| 位置                         | 作用                                            |
| ---------------------------- | ----------------------------------------------- |
| `src/lib/api.ts`             | relay 接口的类型与请求（含对话的流式读取）      |
| `src/store.ts`               | 账号、模型列表、对话列表、提示                  |
| `src/components/Auth.tsx`    | 登录 / 注册（邮箱验证码、Google、Turnstile）    |
| `src/components/Account.tsx` | 点数、套餐购买、兑换码                          |
| `src/views/ChatView.tsx`     | 对话：流式回复、图片附件、重新生成、停止        |
| `src/views/ImagesView.tsx`   | 生图：异步任务，轮询结果，可下载 / 删除         |
| `src/sw.ts`                  | 只用来注销旧版本留下的 Service Worker，不做缓存 |

用到的 relay 接口都在 `apps/relay/src/web-api.ts`（`/ctl/web/*`）和 `user-routes.ts`（登录、账号、支付）。用户看到的是模型，渠道和 Key 只在服务器上；模型的点数价格在 relay 后台「渠道与模型」里配置。

## 开发

先起 relay（默认 8090），再起网页版，dev server 把 `/ctl` 代理到 relay，保证登录 cookie 同源：

```bash
pnpm --filter @aitech/relay dev
pnpm --filter @aitech/web dev
```

打开 http://localhost:5173/ 。relay 后台（`/admin`）里加渠道、模型，并在「默认服务商」打开开关，网页版才有模型可用。邮件没配 SMTP 时，注册验证码拿不到；本地调试可以在测试里用 `mailer` 选项（见 `apps/relay/src/accounts.test.ts`）。`VITE_RELAY_URL` 可以改 relay 地址。

## 部署

```bash
pnpm --filter @aitech/web build
```

网页版是 anydot.app 的首页：把 `apps/web/dist/` 放到服务器的 `/var/www/anydot.app/`，介绍页（`apps/site`）放到 `/var/www/anydot.app/about/`。`pnpm --filter @aitech/web preview:site` 按这个布局在本地预览。nginx 需要：

```nginx
# 旧地址 /app/ 跳回首页
location ^~ /app/ { return 301 /; }
location = /app   { return 301 /; }
location = /sw.js {
    add_header Cache-Control "no-cache" always;
}
location = /index.html {
    add_header Cache-Control "no-cache" always;
}
# 对话是流式输出，不能被缓冲；上传的图片和生成请求体不小
location /ctl/ {
    proxy_pass http://127.0.0.1:8090/;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_buffering off;
    proxy_read_timeout 600s;
    client_max_body_size 30m;
}
```

`assets/` 下的文件名带哈希，可以长缓存。
