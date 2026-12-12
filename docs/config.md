# 配置参考

本页说明 `config/env` 的每一项配置：作用、默认值、必填条件、彼此之间的关系，以及"本地离线运行"和"线上部署"的差异。默认值、启动校验和读取逻辑都在 `server/src/config.js`；模板见 [`config/env.example`](../config/env.example)，部署步骤见 [deploy.md](./deploy.md)。

## 1. 取值顺序

```text
进程环境变量（shell export / docker compose environment / --env-file）
        ↓ 覆盖
config/env 文件（只填充环境里没设置的键）
        ↓ 覆盖
代码默认值（只有可选值有默认；必填缺失会在启动时报错并 exit 1）
```

- `config/env` 由 `cp config/env.example config/env` 生成，已被 git 忽略，不要提交。
- **`NOUSCANVAS_CONFIG_FILE` 不是运行时配置项**，而是"配置文件路径"的引导变量（类似 Docker 的 `--env-file`）：它只从真实环境变量读取，不能写进配置文件；默认 `config/env`。只有需要换路径（或测试隔离）时才设置，平时不需要。
- 与它不同，`NODE_ENV` / `PORT` / `NOUSCANVAS_DATA_DIR` 是普通运行配置，可以写在配置文件里；而 `CONFIG_FILE` 决定"去读哪个文件"。
- 同一个键出现多次时，后出现的值生效。
- 启动前会一次性校验全部配置，把所有问题列出来后 `exit 1`（在打开数据库之前）。
- Docker 部署时 `NODE_ENV` / `PORT` / `NOUSCANVAS_DATA_DIR` 由 `docker-compose.yml` 固定，写在配置文件里不会生效。

## 2. 配置项

### 2.1 运行与存储（可写入配置文件）

| 变量 | 作用 | 默认 | 备注 |
|---|---|---|---|
| `NODE_ENV` | 运行模式 | 未设置（等同开发） | `production` 会改变 Cookie、邮件、AI 的默认行为，见第 4 节 |
| `PORT` | HTTP 监听端口 | `8787` | 只能是 1–65535；Docker 固定 8787 |
| `NOUSCANVAS_DATA_DIR` | 数据目录 | `server/data`（容器内 `/app/data`） | SQLite、上传图片、开发模式邮件 outbox 都在这里；启动时自动创建，不可写则退出 |

### 2.2 对外地址、反向代理与 Cookie

| 变量 | 作用                                                                                                                   | 默认 |
|---|----------------------------------------------------------------------------------------------------------------------|---|
| `NOUSCANVAS_PUBLIC_URL` | 实例对外的**唯一**规范地址（如 `https://nouscanvas.com`）：邮件里的验证链接、OAuth 回调地址都由它拼接                                                 | 空；**生产环境必填** |
| `NOUSCANVAS_BEHIND_PROXY` | 是否运行在反向代理后面（采信 `X-Forwarded-For / -Proto / -Host`）                                                                   | `0` |
| `NOUSCANVAS_COOKIE_SECURE` | 登录会话与 OAuth state cookie 的 `Secure` 标记：`1` = 只允许 HTTPS 传输；`0` = HTTP 也发送；不设置则按 `PUBLIC_URL` / 请求协议自动判断（见下方） | 不设置 |

**PUBLIC_URL**

- 是绝对链接的**唯一来源**：邮件验证链接、OAuth 回调地址都由它拼接，不会使用请求的 `Host`。
- 必须是单个纯 origin：不带路径、查询串、`user:pass`、逗号；多域名/多 IP 不属于它。
- **生产环境（`NODE_ENV=production`）必填**，否则启动失败——攻击链与后果详见下面「生产环境不设置 `PUBLIC_URL` 会怎样」。
- 本地源码运行可以不填：此时只有回环主机（`localhost` / `127.0.0.1` / `[::1]`）能生成链接。
- 它**不影响** WebSocket Origin 判定（那是同源规则，见下方「WebSocket Origin」）。
- 它的 scheme 也参与 `COOKIE_SECURE` 的自动判断：`https://` 时始终给 cookie 加 `Secure`（HTTP 登录直接失败，而不是降级）；显式 `COOKIE_SECURE=0` 仍然可以覆盖。

#### 生产环境不设置 `PUBLIC_URL` 会怎样

**当前行为：直接拒绝启动（fail-closed）。** `NODE_ENV=production` 且未配置时，服务在打开数据库之前退出：

```text
[nouscanvas] configuration error, refusing to start:
  - NOUSCANVAS_PUBLIC_URL is required in production: it is the only source for
    absolute links (verification mail, OAuth redirects)
```

Docker/Compose 固定了 `NODE_ENV=production`，所以容器会启动即退出、反复重启。这是刻意的：宁可部署失败，也不要生成不可信的链接。

如果绕过这层校验（例如公网部署却忘了设 `NODE_ENV=production`，以"开发模式"对外）：

- 注册、重发验证邮件、沙盒升级在拼链接时，请求 `Host` 不是回环 → 返回 500 `server public URL is not configured`，日志提示 `refusing to build a verification link for an untrusted host`；用户永远收不到确认邮件（账号在 `UNVERIFIED_TTL_HOURS` 后连同文档被删除）。
- 第三方登录 `/api/auth/oauth/<provider>/start` 同样 500（无法拼 `redirect_uri`）。
- **不会**退化成"用攻击者的 `Host` 拼链接"：`publicBase()` 在没有 `PUBLIC_URL` 时只接受回环主机。

**为什么必须强制——Host 头注入的完整攻击链**（前提：实现允许从请求 `Host` 推导链接域名）：

1. 攻击者用受害者邮箱发起注册（邮箱尚未被注册时）或对未验证账号触发重发/沙盒升级，并在请求里把 `Host` 改成 `evil.example`。
2. 服务器按该 Host 生成链接 `https://evil.example/api/auth/verify-email?token=...`，并把它寄给受害者——发件人仍然是站点官方邮箱，可信度极高。
3. 受害者点击 → 带 token 的请求落到攻击者服务器，token 泄露；攻击者还可以把这个页面伪装成登录页骗取密码（钓鱼）。
4. 攻击者拿 token 请求真实站点的 `/api/auth/verify-email`，替受害者完成验证/激活。

后果（按攻击入口）：

| 入口 | 被利用后的后果 |
|---|---|
| 用受害者邮箱创建一个新账号（`/api/auth/register`，或 `/try` 沙盒的 `/api/guest/upgrade`；邮箱原本未注册时） | 账号密码是**攻击者设置的**。受害者点击被劫持的链接后 token 泄露，攻击者用它完成验证，随后用"受害者邮箱 + 自己的密码"登录，占用该邮箱身份。走沙盒入口时，攻击者试用期间的文档也会一并变成该账号的内容（这是两个入口唯一的实质差别）。受害者之后再注册该邮箱只会得到通用响应（账号已存在且已验证），无法取回 |
| 对未验证账号触发重发 | 攻击者能让验证请求落到自己域名，替受害者完成"邮箱归属"验证，绕过这条信任边界（账号密码仍在受害者手里） |
| 第三方登录 | `redirect_uri` 由同一个函数拼接；域名被改写时，授权码可能被投递到攻击者域名（多数平台会校验 `redirect_uri` 白名单，但不应依赖这一层） |

当前代码用三道保险关掉这条链：

1. 生产环境强制要求 `PUBLIC_URL`（启动校验，缺失即退出）；
2. 配置了 `PUBLIC_URL` 时**永远用它**，忽略请求的 `Host` / `X-Forwarded-Host`；
3. 没配 `PUBLIC_URL` 的情况下，生成链接时会判断 `Host` 是不是回环地址（`localhost` / `127.x.x.x` / `::1`），不是的话报错，不允许生成链接。

**填错 `PUBLIC_URL` 的后果**（不会启动失败，但功能会坏）：

- 邮件链接指向 `localhost`、内网 IP 或错误端口 → 外部用户点不开；
- 与 OAuth 平台登记的 `redirect_uri` 不一致 → 第三方登录回调失败；

**WebSocket Origin**

- `/ws` 只接受两类 Origin（`server/src/security/host.js`）：
  1. **同源**：Origin 的 host（含端口）等于请求的 `Host` 或 `X-Forwarded-Host`。这条本身就是"防跨站 WebSocket 劫持"的检查；
  2. **回环**：`localhost` / `127.0.0.1` / `[::1]`，方便本地开发。
- 因此反代必须让 `Host` 或 `X-Forwarded-Host` 指向页面实际使用的域名（项目 nginx 模板同时设置两者）。如果代理把 `Host` 改写成 upstream 地址、又没设 `X-Forwarded-Host`，握手会被 4403 拒绝（界面显示"未连接"）——这是 fail-closed，不是放行。
- 没有"额外白名单"配置：要支持另一个入口域名，让代理正确转发 `Host` / `X-Forwarded-Host`，或把它 301 到主域名。
- 端口要一致：页面是 `https://host:8443` 时 Origin 带 `:8443`；nginx 的 `$host` 不带端口，改用 `$http_host`（`proxy_set_header X-Forwarded-Host $http_host;`）。
- `PUBLIC_URL` 换成什么域名、端口，都不会影响 WebSocket 判定。
- 开发环境什么都不配也能连（同源 + 回环），换端口/IP 都不需要改配置。

**为什么"同源就允许"不是头注入漏洞**

- `Origin` 和 WebSocket 握手的 `Host` 都由**浏览器**写入：页面 JS 没有 API 能自定义握手头（`new WebSocket()` 只接受 URL 和子协议），`Origin` 恒等于页面真实来源、`Host` 恒等于连接 URL 的主机。所以 `Origin.host === Host` 只能由"页面确实由该主机提供服务"满足，这正是跨站 WebSocket 劫持（CSWSH）的标准防护方式。
- 非浏览器客户端（curl、`ws` 库）当然能伪造这两个头，但 WS 连接还需要会话 cookie；拿不到 cookie 时伪造没有意义（能拿到 cookie 的攻击者本来也不需要绕过这一层）。DNS rebinding 让"攻击者域名解析到你的 IP"时 Origin 可能等于 Host，但浏览器只会带上**该域名自己的** cookie，不会泄露真实域名的会话。
- 服务端对取值做了约束：只接受 `http/https` 的裸 origin，拒绝带 `user:pass`、路径、查询、fragment 的值，`null` / 非法值一律拒绝（`server/src/security/host.js`）。
- 真正要避免的是**代理配置**：不要在代理上删除 `Origin`（删掉后浏览器请求会被当成非浏览器客户端），并让 `Host` 或 `X-Forwarded-Host` 保持为页面使用的域名（改写 `Host` 时必须设置 `X-Forwarded-Host`），否则同源会 fail-closed。会话 cookie 的 `SameSite=Lax` 在现代浏览器里还会拦掉跨站 WS 握手的 cookie，可作第二层，但实现并不完全一致，不应依赖它。

**BEHIND_PROXY**

| | `0` / 不设置 | `1` |
|---|---|---|
| `req.ip` | TCP 对端地址（nginx 后面就是 `127.0.0.1`） | `X-Forwarded-For` 最左端（原始客户端），缺失时回退 TCP 对端 |
| `req.protocol` | TCP 是否加密（代理后面通常是 `http`） | `X-Forwarded-Proto`（多值取最后一个），缺失时回退 TCP |
| `req.host` | 请求的 `Host` 头 | `X-Forwarded-Host`（多值取最后一个），缺失时回退 `Host` |

- 开启后按 IP 的限流才能按真实客户端计数；`COOKIE_SECURE` 的自动判断才能看到 https。
- 含义是"无条件信任直连对端"，所以后端必须只允许代理访问（绑定 `127.0.0.1:8787` 或防火墙拦截），否则客户端可以伪造转发头绕过限流。

**COOKIE_SECURE**（`server/src/auth/session.js`）

**用户视角**

- 它决定“登录状态在什么网络协议下可以被浏览器带回来”：
  - **站点是 HTTPS**：保持 `1`（或不设置）。浏览器只会把会话 cookie 发到 HTTPS 请求上；即使页面混入 `http://` 资源、或用户误访问了 http 地址，登录凭证也不会跟着明文发出去。
  - 如果 `PUBLIC_URL` 明确是 `https://`，即使某次请求被识别成 http，也会强制加 `Secure`——用 HTTP 登录会直接失败（fail-closed），不会静默降级。
  - **本地 / 内网用 HTTP 调试**：设 `0`。否则浏览器会丢弃带 `Secure` 的 cookie，表现为“登录成功却马上回到登录页”。
  - **同一站点既能 HTTP 又能 HTTPS 访问**：设 `1` 并强制跳转 HTTPS；设 `0` 会让会话在 HTTP 上明文传输。
- 它**不负责**密码如何保存，也不加密 cookie 内容；它只控制浏览器“什么时候允许发送这个 cookie”。

**原理**

- `Secure` 是 cookie 的标准属性：带该属性的 cookie 只在 `https://` 请求中回传；浏览器从 `http://` 收到的 `Set-Cookie: ...; Secure` 会直接丢弃（部分浏览器对 localhost 有“可信来源”例外）。
- 服务端在登录/注册/登出时给会话 cookie（以及 OAuth state cookie）加不加这个属性，规则如下：

| 请求看到的协议 | 结果 |
|---|---|
| `PUBLIC_URL` 是 `https://` | 始终加 `Secure`（即使请求被识别成 http；显式 `0` 仍然优先） |
| https（直接 TLS，或可信代理转发 `X-Forwarded-Proto: https`） | 加 `Secure` |
| http 且 `NOUSCANVAS_BEHIND_PROXY=1`（可信代理明确说是 http） | 不加（否则浏览器会丢弃 cookie，登录跳回登录页） |
| 没有请求上下文，或没有可信代理 | `NODE_ENV=production` 时加，否则不加（历史默认） |

- 显式 `1` / `0` 永远优先于自动判断；`req.protocol` 只有在 `NOUSCANVAS_BEHIND_PROXY=1` 且直连对端可信时才采信 `X-Forwarded-Proto`，直连客户端无法伪造。
- `HttpOnly` 与 `SameSite=Lax` 始终启用，与本开关无关。

### 2.3 账号、会话与邮件

| 变量 | 作用 | 默认 | 必填条件 |
|---|---|---|---|
| `NOUSCANVAS_EMAIL_VERIFICATION` | `1` = 注册后需点邮件链接；`0` = 注册即激活并登录 | `0` | — |
| `NOUSCANVAS_SMTP_HOST` | SMTP 主机 | 空 | 生产环境 + 验证开启时必填 |
| `NOUSCANVAS_SMTP_PORT` | SMTP 端口 | `587` | 465 会自动启用 SSL |
| `NOUSCANVAS_SMTP_SECURE` | `1` = 隐式 SSL，`0` = STARTTLS | `0` | — |
| `NOUSCANVAS_SMTP_USER` / `_PASS` | SMTP 认证 | 空 | 需要认证时 |
| `NOUSCANVAS_SMTP_FROM` | 发件人地址 | 回退到 `_USER` | 与 `_USER` 至少配置一个（判据见下） |
| `NOUSCANVAS_UNVERIFIED_TTL_HOURS` | 未验证账号宽限期，到期后账号连同文档一起删除 | `48`（1/3600–8760） | 仅验证开启时有意义 |
| `NOUSCANVAS_MAX_SESSIONS_PER_USER` | 每账号保留的会话数，超出丢最旧 | `20`（1–100） | — |
| `NOUSCANVAS_ADMIN_EMAILS` | 登录/注册时提升为管理员的邮箱，逗号分隔 | 空 | — |

- SMTP 可用判据：`mailConfigured() = SMTP_HOST && (SMTP_FROM || SMTP_USER)`。
- 开发环境没配 SMTP 时：验证链接写入 `<数据目录>/outbox/`、打印到控制台，并在注册/重发的响应里返回 `devVerificationUrl`（前端可直接点）。
- 生产环境没配 SMTP：启动校验失败；运行中拒绝需要发信的操作。
- 验证 token 有效期固定 24 小时，重发会作废旧 token。
- 第三方登录创建的账号立即视为已验证，不使用未验证宽限期。
- 管理员入口 `/admin` 只对 `ADMIN_EMAILS` 中的账号开放。

### 2.4 第三方登录（OAuth 2.0）

- 每个 provider 只有在 **CLIENT_ID 和 CLIENT_SECRET 都配置**时才启用，登录卡才显示按钮：
  `NOUSCANVAS_OAUTH_{GOOGLE|APPLE|WECHAT|QQ|FEISHU|DINGTALK}_CLIENT_ID` / `_CLIENT_SECRET`。
- 回调地址固定为 `NOUSCANVAS_PUBLIC_URL + /api/auth/oauth/<provider>/callback`：没有 `PUBLIC_URL` 就无法正确回调。
- 可覆盖端点（自建网关/mock 用）：`NOUSCANVAS_OAUTH_<PROVIDER>_AUTHORIZE_URL` / `_TOKEN_URL` / `_USERINFO_URL`。
- `NOUSCANVAS_OAUTH_MOCK=1` 是纯测试 provider（不发网络请求），**生产环境不要开启**（代码不拦，靠部署自律）。
- 同一邮箱的第三方登录会与已有邮箱账号自动关联，始终只有一个账号。

### 2.5 访客沙盒（`/try`）

| 变量 | 作用 | 默认 |
|---|---|---|
| `NOUSCANVAS_GUEST` | `0` 关闭：`/try` 302 到 `/`，`POST /api/guest/session` 返回 403 | `1` |
| `NOUSCANVAS_GUEST_TTL_HOURS` | 沙盒存活时长（可填小数，测试用） | `2` |
| `NOUSCANVAS_GUEST_MAX_DOCS` | 沙盒文档数上限（含自动创建的示例文档） | `3`（1–20） |
| `NOUSCANVAS_GUEST_AI` | 沙盒是否允许调用 AI（每次调用都花钱，默认关） | `0` |
| `NOUSCANVAS_GUEST_SESSIONS_PER_IP` | 每 IP 每小时可创建数量 | `20` |
| `NOUSCANVAS_GUEST_SESSIONS_PER_DAY` | **整实例**每天可创建数量（不分 IP） | `500` |
| `NOUSCANVAS_GUEST_SWEEP_MS` | 清理周期（过期沙盒、会话、未验证账号共用） | `1800000`（30 分钟） |

沙盒限制（代码固定）：不能邀请成员、不能上传附件、受文档数上限约束；升级为正式账号后内容保留。

### 2.6 AI

| 变量 | 作用 | 默认 |
|---|---|---|
| `AI_DISABLED` / `NOUSCANVAS_AI_DISABLED` | `1` 关闭所有外部 AI 调用，退回本地规则 | `0` |
| `AI_API_KEY` | 密钥；唯一认的键名（不读 `OPENAI_API_KEY` 等） | 无；AI 开启时必填 |
| `AI_API_STYLE` | `openai` 或 `anthropic`；不设时按 `AI_BASE_URL` 是否含 `anthropic` 推断 | 推断 |
| `AI_BASE_URL` | 实际后端地址（DeepSeek / OpenAI / Ollama / vLLM / 网关） | `https://api.deepseek.com`（openai）或 `https://api.anthropic.com`（anthropic） |
| `AI_MODEL` | 模型名 | `deepseek-flash`（openai）或 `claude-sonnet-4-5`（anthropic） |
| `AI_TLS_INSECURE` | 自签证书时设 `1`；**非 production 默认允许不安全 TLS**（除非显式设 `0`） | 见说明 |
| `ANTHROPIC_VERSION` | Anthropic 版本头 | `2023-06-01` |

- 单次 AI 调用超时 20 秒；失败或关闭时自动走本地整理逻辑，画布功能不受影响。
- AI 调用按账号限流（30 次 / 5 分钟），调用次数/token/耗时可在 `/admin` 查看。

## 3. 配置之间的关系

```text
NODE_ENV ─┬─▶ production 时：Cookie 默认 Secure、邮件验证必须配 SMTP、AI 自签证书必须显式允许
          └─▶ 开发时：邮件写 outbox 并返回 devVerificationUrl、AI 默认容忍自签证书

AI_DISABLED=1 ──▶ AI_API_KEY 不再必填，AI 端点退回本地规则
AI_API_STYLE ──▶ 决定协议方言与默认 AI_BASE_URL / AI_MODEL

EMAIL_VERIFICATION=1 ─┬─▶ 生产环境必须同时配置 SMTP
                      ├─▶ 注册后的账号先进入"未验证"，受 UNVERIFIED_TTL_HOURS 约束
                      └─▶ /api/capabilities 的 emailVerification=true，前端据此显示提示

PUBLIC_URL（生产必填）──▶ 邮件验证链接、OAuth 回调地址的唯一来源
PUBLIC_URL 为空（仅开发）──▶ 只有回环主机能生成链接
WS Origin 判定 ──▶ 同源（Origin host == 请求 Host / X-Forwarded-Host）或回环

BEHIND_PROXY=1 ─┬─▶ req.ip 来自 X-Forwarded-For ⇒ 按 IP 限流按真实客户端计数
                └─▶ req.protocol 来自 X-Forwarded-Proto ⇒ COOKIE_SECURE 自动判断能看到 https

GUEST=0 ──▶ /try 重定向、沙盒接口 403；/api/capabilities 的 guest=false
GUEST_SWEEP_MS ──▶ 过期沙盒、过期会话、过期未验证账号共用同一个清理周期
```

## 4. 本地离线 vs 线上部署

`NODE_ENV` 是两者行为差异的分水岭：

| 行为 | 本地（不设 `NODE_ENV`） | 线上（`NODE_ENV=production`，Docker/Compose） |
|---|---|---|
| 会话 cookie 默认 `Secure` | 否（显式 `COOKIE_SECURE=1` 才加） | 是（除非 `COOKIE_SECURE=0`，或 `BEHIND_PROXY=1` 且代理报告 http） |
| `PUBLIC_URL` | 可留空：只有回环主机能生成链接 | **必填**，否则拒绝启动 |
| 邮箱验证开启时 | SMTP 可不配：链接写 outbox、响应返回 dev 链接 | SMTP 必配 |
| AI 自签证书 | 默认允许 | 必须显式 `AI_TLS_INSECURE=1` |
| 数据目录 | 默认 `server/data` | 容器 `/app/data`，需 UID 1000 可写 |
| 访问链路 | 直连 `http://localhost:8787` | nginx/Caddy 终止 TLS → `127.0.0.1:8787`，需 `BEHIND_PROXY=1` |
| WebSocket Origin | 同源 + 回环即可，无需配置 | 同源 + 回环即可；反代必须透传 `Host` 或设置 `X-Forwarded-Host` |
| 邮件 / OAuth / AI | 可以全部关闭，完全离线可用 | 按需开启 |

### 4.1 本地离线（当前开发机）

```ini
# PUBLIC_URL 留空：链接按请求的 Host + 实际端口生成，换端口不用改配置。
# 只接受回环 Host；要用局域网 IP 调试验证邮件就填 http://<IP>:<端口>（端口变要改）。
# NOUSCANVAS_PUBLIC_URL=
NOUSCANVAS_COOKIE_SECURE=0
# WS Origin 无需配置：同源或回环即可（反代需透传 Host / X-Forwarded-Host）
NOUSCANVAS_EMAIL_VERIFICATION=0
NOUSCANVAS_GUEST=1
AI_DISABLED=1     # 或接本地模型：AI_BASE_URL=http://127.0.0.1:11434 + AI_API_KEY=任意
```

> 如果填了 `PUBLIC_URL`，它在**任何环境**都会原样用于拼链接（`NODE_ENV` 只影响"是否必填"，不影响"是否使用"），所以换端口时链接会指向旧端口。

### 4.2 内网（局域网 HTTP，无域名）

```ini
# 用固定 IP 对外时，PUBLIC_URL 填实际访问地址；端口变了要同步修改。
NOUSCANVAS_PUBLIC_URL=http://192.168.1.20:8787
NOUSCANVAS_COOKIE_SECURE=0
# 同源（Origin host == 请求 Host）与回环始终允许，通常无需额外配置；
# 反代/网关如果改写了 Host，必须让它同时设置 X-Forwarded-Host 为页面域名
NOUSCANVAS_EMAIL_VERIFICATION=0
```

### 4.3 公网 HTTPS（反向代理）

```ini
NODE_ENV=production
NOUSCANVAS_DATA_DIR=/app/data
NOUSCANVAS_PUBLIC_URL=https://nouscanvas.com
# 同源即可连 WS；反代必须让 Host 或 X-Forwarded-Host 等于页面域名
NOUSCANVAS_COOKIE_SECURE=1        # 或删除该行，靠 BEHIND_PROXY + X-Forwarded-Proto 自动判断
NOUSCANVAS_BEHIND_PROXY=1
NOUSCANVAS_EMAIL_VERIFICATION=1
NOUSCANVAS_SMTP_HOST=smtp.example.com
NOUSCANVAS_SMTP_PORT=465
NOUSCANVAS_SMTP_SECURE=1
NOUSCANVAS_SMTP_USER=noreply@example.com
NOUSCANVAS_SMTP_PASS=...
NOUSCANVAS_SMTP_FROM=Nous Canvas <noreply@example.com>
AI_API_KEY=...
```


配套要求：

- nginx 转发 `Host`、`X-Forwarded-Proto`、`X-Forwarded-Host`、`X-Forwarded-For` 和 WebSocket 升级头（模板见 [deploy.md](./deploy.md) 的"使用 HTTPS 反向代理"一节）；
- 容器端口只绑 `127.0.0.1:8787`，不要让公网直连后端；
- OAuth 的回调地址按 `PUBLIC_URL` 到各平台登记。

## 5. 启动校验会拒绝的写法

| 配置 | 规则 |
|---|---|
| `AI_DISABLED` / `NOUSCANVAS_AI_DISABLED` / `NOUSCANVAS_COOKIE_SECURE` / `NOUSCANVAS_BEHIND_PROXY` / `NOUSCANVAS_GUEST` / `NOUSCANVAS_GUEST_AI` | 只能是 `0` 或 `1` |
| `PORT` / `NOUSCANVAS_SMTP_PORT` | 1–65535 的整数 |
| `AI_API_STYLE` | `openai` 或 `anthropic` |
| `AI_BASE_URL` | 绝对 `http://` 或 `https://` URL |
| `NOUSCANVAS_PUBLIC_URL` | 一个纯 origin：不能有逗号/空白/路径/查询/`user:pass` |
| `NOUSCANVAS_GUEST_TTL_HOURS` | 1/3600 – 720 |
| `NOUSCANVAS_GUEST_MAX_DOCS` | 1–20 |
| `NOUSCANVAS_GUEST_SESSIONS_PER_IP` | 1–1000 |
| `NOUSCANVAS_GUEST_SESSIONS_PER_DAY` | 10–100000 |
| `NOUSCANVAS_GUEST_SWEEP_MS` | 200 – 86400000 |
| `NOUSCANVAS_UNVERIFIED_TTL_HOURS` | 1/3600 – 8760 |
| `NOUSCANVAS_MAX_SESSIONS_PER_USER` | 1–100 |
| `NODE_ENV=production` | 必须配置 `NOUSCANVAS_PUBLIC_URL`（绝对链接的唯一来源） |
| `NOUSCANVAS_EMAIL_VERIFICATION=1` + `NODE_ENV=production` | 必须配置 SMTP |
| AI 开启（`AI_DISABLED!=1`） | 必须有 `AI_API_KEY` |

## 6. 代码里固定、不能通过配置修改的值

**限流**（`server/src/security/rate-limit.js`，进程内固定窗口计数）：

| 场景 | 上限 |
|---|---|
| 登录 | 10 次 / 5 分钟（每账号）+ 60 次 / 5 分钟（每 IP） |
| 注册 | 20 次 / 小时（每 IP） |
| 重发验证邮件 | 3 次 / 15 分钟（每账号）+ 10 次 / 小时（每 IP） |
| OAuth 启动 | 30 次 / 5 分钟（每 IP） |
| 沙盒创建 | `GUEST_SESSIONS_PER_IP` / 小时（每 IP）+ `GUEST_SESSIONS_PER_DAY` / 天（整实例） |
| 沙盒升级 | 10 次 / 小时（每 IP） |
| AI | 30 次 / 5 分钟（每账号） |
| 访客反馈 | 3 次 / 小时（每账号） |

**资源上限**（`server/src/config.js` 常量）：单文档 10000 节点 / 8 MB JSON、每账号 200 文档、每文档 500 快照、WebSocket 帧 1 MB、单张图片 10 MB。

**时限**：会话 cookie 30 天、验证 token 24 小时、未验证账号默认 48 小时、沙盒默认 2 小时。

## 7. 常见坑

1. **Docker 里用 HTTP 访问导致登录"成功却回登录页"**：`NODE_ENV=production` 默认给 cookie 加 `Secure`，浏览器在 `http://IP:8787` 会丢弃它。解决：`BEHIND_PROXY=1` + nginx 传 `X-Forwarded-Proto`，或显式 `COOKIE_SECURE=0`。
2. **把多个域名写进 `PUBLIC_URL`**：现在会直接启动失败；它只能是一个纯 origin。WebSocket 不读它，只看同源/回环。
3. **反代改写 Host 后显示"未连接"**：页面 Origin 与请求 `Host` 不一致，`/ws` 会 4403。修 nginx 的 `proxy_set_header Host $host`，或至少设置 `proxy_set_header X-Forwarded-Host $host`（非标准端口用 `$http_host`）。
4. **上线后邮件链接指向 localhost**：`PUBLIC_URL` 还停留在本地调试值。
5. **`BEHIND_PROXY=1` 但 8787 对公网开放**：客户端可伪造 `X-Forwarded-For/-Proto`，必须只允许代理访问。
6. **数据目录权限**：Linux 绑定挂载需 `chown -R 1000:1000`，否则启动报 `data directory is not writable`。
7. **本机 `config/env` 影响冒烟测试**：配置了真实 SMTP 时，`test:auth` / `test:oauth` 会真的发信并打乱时序；相关测试已用 `NOUSCANVAS_CONFIG_FILE` 指向不存在的临时文件做隔离。
8. **`NODE_ENV=production` 却忘了 `PUBLIC_URL`**：容器会直接退出并提示 `NOUSCANVAS_PUBLIC_URL is required in production`；Docker 方式部署尤其容易漏，因为 compose 固定了 production。

## 8. 相关文档

- [config/env.example](../config/env.example) — 带注释的完整模板
- [deploy.md](./deploy.md) — 部署步骤、Docker、HTTPS 反向代理
- [architecture.md](./architecture.md) — 账号角色、会话、限流与安全设计
- [backup.md](./backup.md) — 数据目录备份与恢复演练
