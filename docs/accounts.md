# P4 多文档 + 账号 + 分享

> 状态：**MVP 已实现**
> 账号：邮箱 + 用户名 + 密码；**邮箱确认可选**（默认关闭，`NOUSCANVAS_EMAIL_VERIFICATION=1` 开启）；无匿名账号。
> 例外：`/try` 的**试用沙盒**是一个临时的 `users` 记录（`is_guest=1`，默认 2 小时后自动删除），
> 不属于"匿名账号"：它同样受 `requireDoc` 约束，且不能邀请、上传或使用 AI，详见第 7 节。
> 文档：一个账号可拥有/加入多个文档；只有成员能访问。
> 邀请：拥有者按邮箱邀请；未受邀用户访问返回 403。

## 1. 账号

- 注册：`POST /api/auth/register` `{ email, username, password, passwordConfirm }`
  - 邮箱小写归一，用户名/邮箱唯一（大小写不敏感）
  - 密码最少 8 位；`passwordConfirm` 必须一致
  - `scrypt` + 随机盐保存
  - **默认（邮箱验证关闭）**：账号立即激活并直接建立登录会话（响应带 `user` 和 `documents`），不生成令牌、不发邮件
  - **`NOUSCANVAS_EMAIL_VERIFICATION=1` 时**：注册后账号为 **未验证**，但仍建立登录会话
    （`user.role = "unverified"`），右上角倒计时提醒
    - 生成 24 小时有效的邮箱确认令牌（数据库只存 sha256）
    - 发送确认邮件；点击链接后转为已验证；`NOUSCANVAS_UNVERIFIED_TTL_HOURS`（默认 48h）
      内未点击则账号与文档一起删除
- 登录：`POST /api/auth/login` `{ email, password }`
  - 开启邮箱验证时：邮箱账号以 **未验证** 身份登录（返回 `user.role = "unverified"`，
    右上角显示倒计时），账号与文档在 `NOUSCANVAS_UNVERIFIED_TTL_HOURS`（默认 48h）后
    被删除；点击确认链接后转为已验证
  - 关闭邮箱验证时：历史遗留的未验证账号会在首次登录时自动激活
  - 仅用第三方注册、从未设置密码的账号：返回 `409 { code: "use_third_party", providers }`，
    前端自动切到对应的第三方登录按钮
- 确认：`GET /api/auth/verify-email?token=...`
  - 成功：标记 verified、删除令牌、接受待处理邀请、认领旧 `shared`、创建默认文档
  - 重定向到 `/?verified=1&email=...`（前端提示登录）
  - 失败/过期：`/?verify=invalid`
- 重新发送：`POST /api/auth/resend-verification` `{ email }`（不泄露账号是否存在；验证关闭时直接返回提示，不发邮件）
- 会话：HttpOnly `nouscanvas_session` Cookie，30 天；服务端只存 token 的 sha256
- 首个完成注册/验证的账号会**认领旧的 `shared` 文档**（`owner_id IS NULL` 时）
- 迁移前已存在的账号会自动标记为已验证，避免升级后无法登录

### 邮箱验证开关

```bash
export NOUSCANVAS_EMAIL_VERIFICATION=0   # 默认：注册后直接登录
export NOUSCANVAS_EMAIL_VERIFICATION=1   # 注册需邮箱确认（生产需要 SMTP）
```

支持 `1/true/yes/on` 视为开启，其余（包括空值、`0`）视为关闭。`GET /api/health` 会返回 `emailVerification: true|false` 便于排查。

### SMTP 配置

只有开启邮箱验证且配置 SMTP 才会真正发邮件：

```bash
export NOUSCANVAS_SMTP_HOST=smtp.example.com
export NOUSCANVAS_SMTP_PORT=587
export NOUSCANVAS_SMTP_SECURE=0          # 465 时设为 1
export NOUSCANVAS_SMTP_USER=no-reply@example.com
export NOUSCANVAS_SMTP_PASS=...
export NOUSCANVAS_SMTP_FROM="Nous Canvas <no-reply@nouscanvas.com>"
export NOUSCANVAS_PUBLIC_URL=https://nouscanvas.com
```

- 开启验证、未配置 SMTP 且非 production：**开发模式**把确认链接写入 `server/data/outbox/` 并打印到日志，注册响应带 `devVerificationUrl`，前端显示可点击链接。
- 开启验证、`NODE_ENV=production` 且未配置 SMTP：注册返回 503，避免产生永远无法验证的账号。
- 关闭验证（默认）时完全不读取 SMTP 配置，也不会写 outbox。
- 生产建议设置 `NOUSCANVAS_PUBLIC_URL`，否则链接使用请求的 Host。

## 1.1 账号角色与第三方登录

角色（`publicUser().role`）：

| role | 含义 | 有效期 |
|---|---|---|
| `guest` | `/try` 访客沙盒（`is_guest=1`） | `NOUSCANVAS_GUEST_TTL_HOURS`（默认 2h），到期删除数据 |
| `unverified` | 邮箱注册但未点确认链接 | `NOUSCANVAS_UNVERIFIED_TTL_HOURS`（默认 48h），到期删除账号+文档 |
| `verified` | 已验证邮箱账号 | 长期 |
| `admin` | `NOUSCANVAS_ADMIN_EMAILS` 中的账号 | 长期 |

第三方登录（OAuth 2.0 授权码流程）：

```text
GET /api/auth/providers                 已启用的 provider 列表
GET /api/auth/oauth/:provider/start     跳转授权页（带一次性 state，Cookie 绑定）
GET|POST /api/auth/oauth/:provider/callback  换取用户信息、创建/关联账号、建立会话
```

- 支持 `google` / `apple` / `wechat` / `qq` / `feishu` / `dingtalk`；只在配置了
  `NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID` + `_CLIENT_SECRET` 时启用。
- 新账号由第三方创建时立即标记为已验证（`password_set = 0`，没有可用密码）。
- 该邮箱已经用邮箱注册过时：自动写入 `oauth_accounts` 完成关联并标记已验证，
  **仍只有一条 `users` 记录**，之后邮箱密码与第三方两种方式都能登录。
- 未提供邮箱的 provider（微信/QQ 等）使用 `<provider>-<subject>@oauth.invalid`
  占位地址，同样视为已验证。
- `NOUSCANVAS_OAUTH_MOCK=1` 提供仅用于测试的 `mock` provider，不访问网络。

## 2. 文档与角色

```text
documents.owner_id
document_members(document_id, user_id, role)  -- owner / editor
document_invites(document_id, email, role, accepted_at)
```

- 拥有者（owner）：读、写、邀请、改名
- 成员（editor）：读、写
- 非成员：列表不可见；内容/版本/上传返回 403
- 新文档默认内容是单个根节点；标题即根节点文本

接口：

```text
GET    /api/documents                 我加入/拥有的文档
POST   /api/documents                 创建
PATCH  /api/documents/:docId          改名（owner）
GET    /api/documents/:docId/content  读内容
PUT    /api/documents/:docId/content  写内容（成员）
GET    /api/documents/:docId/members  成员 + 待处理邀请
POST   /api/documents/:docId/invites  邀请（owner）
```

版本、Diff、CRDT 和上传全部使用同一个 `:docId` 并做成员校验。

## 3. 邀请

- 拥有者输入邮箱；不存在的账号会写入 `document_invites`
- 该邮箱注册（并在开启邮箱验证时完成确认）后自动加入文档并标记 accepted
- 已存在的账号会直接加入 `document_members`（状态 `added`）
- 被邀请者会在文档列表看到该文档
- 非 owner 调用邀请接口返回 403
- 当前没有单独的邀请邮件；邀请在对方注册/登录后生效

## 4. 权限与实时协作

- WebSocket 握手读取 Cookie 验证会话；`join` 必须带 `docId` 并校验成员关系
- presence 按文档隔离；未授权的 `join` 关闭连接（4403）
- Y.Doc 按 `docId` 维护；一个文档的 CRDT 更新只广播给该文档在线成员
- 图片：`uploads` 表记录 `document_id`；`GET /uploads/:file` 需要登录且是该文档成员
- 旧版 `shared` 图片在启动时自动映射到 `shared` 文档

## 5. 兼容与迁移

- `documents` 增加 `owner_id` / `title`；旧 `shared` 保留
- 第一个注册（开启验证时为完成验证）的账号认领 `shared`（标题默认“My Nous”），原有节点/版本/帖子/图片继续可用
- 旧 `/api/document`、`/api/upload` 保留但要求登录且能访问 `shared`
- 旧 PUT 仍会同步到该文档 Y.Doc，但新客户端不再使用 PUT

## 6. 安全边界

已做：
- 邮箱确认链接（24h、一次性、数据库只存哈希；仅在开启时使用）
- 验证链接只使用 `NOUSCANVAS_PUBLIC_URL` / `NOUSCANVAS_ALLOWED_HOSTS` 里的主机，不再信任请求 `Host` 头
- 开启邮箱验证时，未验证账号只能以 `unverified` 角色登录，到期（默认 48h）后删除账号与文档
- HttpOnly 会话 Cookie、SameSite=Lax
- 密码 scrypt + salt
- 所有文档/版本/上传/WS 成员校验
- 上传文件按文档归属鉴权，并校验图片魔数；SVG 走形状白名单 + 返回时 CSP sandbox
- 登录/注册/重发验证邮件/邀请/AI 接口限流（进程内固定窗口）
- 全站安全响应头：CSP、nosniff、X-Frame-Options、Referrer-Policy、HSTS（HTTPS 时）
- WebSocket：Origin 校验、1 MiB 消息上限、30s 心跳清理
- 文档/版本/节点数量上限，AI 返回的节点 id 过滤 `__proto__` 等保留键

暂未做：
- 找回密码
- 邀请邮件通知（需要另发邮件；当前确认邮件已接 SMTP）
- CSRF token（当前依赖 SameSite=Lax + JSON 同源）
- 验证码（限流已有，图形/滑块验证码未做）
- 成员移除、转让拥有者、文档删除的回收站
- 多角色（当前 owner/editor）
- 审计日志

## 7. 试用沙盒 /try（无需登录）

> 目标：让访客**不注册**就能用完整应用，且服务器可随时清空。
> 实现方式：访客不是"假会话"，而是一条普通的 `users` 记录（`is_guest = 1` +
> `guest_expires_at`），因此 `requireDoc`、WebSocket `join`、版本、内容读写等**所有
> 既有鉴权路径原样复用**，只在少数入口额外限制。

```text
POST /api/guest/session   创建/复用沙盒会话（无会话时新建用户 + 起始文档）
POST /api/guest/upgrade   把当前沙盒原地升级为正式账号（保留全部文档）
GET  /try                 同一份前端；客户端检测路径后改走 /api/guest/session
GET  /                    未登录或访客是介绍首页；正式账号直接返回画布
GET  /app                 始终返回画布编辑页（未登录时显示登录卡）
```

- 会话：同样的 HttpOnly Cookie，但有效期取 `min(TTL, 30 天)`；请求时若已过期，
  `userFromCookie()` 直接拒绝（401）并删除该 session
- 起始文档：`guestStarterContent()` 生成一份带标签、引用实例和帖子的示例，落在
  `Try Nous Canvas`，避免空白画布
- 邮箱：`guest-<random>@guest.invalid`（`.invalid` 永久保留、不可能收信，也不会与真实
  注册冲突）；`/api/auth/me`、WS `welcome`、成员列表都通过 `publicUser()` 隐藏它
- 沙盒限制（返回 `403 { code: "guest_restricted" }`）：
  - 邀请成员 `POST /api/documents/:id/invites`
  - 附件上传 `POST /api/documents/:id/upload`、`POST /api/upload`
  - AI 四个接口（除非 `NOUSCANVAS_GUEST_AI=1`）
  - 文档数量：`NOUSCANVAS_GUEST_MAX_DOCS`（默认 3，含起始文档），超限
    `409 { code: "guest_doc_limit" }`
  - 反馈限流 3 次/小时/账号
- 清理：启动时 + 每 `NOUSCANVAS_GUEST_SWEEP_MS`（默认 30 分钟）执行 `sweepGuests()`，
  删除过期沙盒的文档（含版本、成员、上传文件）、session、令牌和用户行；`feedback`
  记录保留（唯一的试用信号）
- 升级（`POST /api/guest/upgrade`）：
  - 邮箱验证关闭（默认）：立即把同一行改成正式账号（`is_guest = 0`、清空过期时间），
    密码重新 scrypt 加盐，**文档/版本/成员关系全部保留**，会话继续有效
  - 邮箱验证开启：凭据先写入 `guest_upgrades`，沙盒**保持 guest 状态**直到确认链接被
    点击（避免未验证账号抢占他人邮箱）；点击后 `GET /api/auth/verify-email` 应用升级，
    成功重定向 `?verified=1&upgraded=1`，邮箱/用户名被占用则 `?verify=conflict`
- 关停：`NOUSCANVAS_GUEST=0` 时 `/try` 302 到 `/`，`/api/guest/session` 返回 403

配置项见 `config/env.example` 的「Guest sandbox (/try)」一节；`GET /api/health`
返回 `guest: true|false` 便于巡检。

## 8. 测试

```bash
cd server
npm run test:auth        # 强制 NOUSCANVAS_EMAIL_VERIFICATION=1，覆盖确认链接流程
npm run test:email-off   # 默认关闭验证：注册即登录、不发邮件
npm run test:guest       # 试用沙盒：创建/复用、限制、文档上限、原地升级、过期清理
npm run test:oauth       # 第三方登录（mock）、账号关联、四种角色、未验证 2 天过期清理
npm run test:landing     # 首页介绍页、/app 编辑页、/try 试用页与登录后入口
```

覆盖：
- 未登录 401
- 二次密码不一致 400
- 开启验证时：注册返回 verification_required，未验证账号以 `role=unverified` 登录并显示倒计时
- 点击确认链接后登录
- 关闭验证时：注册返回 200 且 `verification_required=false`，直接带会话 Cookie；`/api/auth/me` 可用；resend 不发邮件
- 创建多文档
- 邀请未注册邮箱 → 注册（验证开启时确认）后自动加入
- 未受邀访问 403
- 非 owner 邀请 403
- 上传图片只有成员可读
- 版本提交/列表需要成员权限
- 旧 `shared` 首个注册账号认领
- 试用沙盒：`/try` 返回前端、访客会话带 Cookie 且 `user.isGuest`、起始文档有内容、
  内容可读写、邀请/上传/AI 全部 403 `guest_restricted`、成员邮箱被隐藏、重复调用复用同一
  沙盒、文档上限 409 `guest_doc_limit`、原地升级后文档数不变且邀请恢复可用、过期后 401
  并被 sweep 删除（含文档）
