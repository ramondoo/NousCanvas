# 架构与实现

> 本文描述**当前代码**的实际结构与行为，不是规划稿。已被实现推翻的旧设计与过程记录可在 git 历史中查看。

## 1. 技术栈与运行形态

| 层 | 选型 |
|---|---|
| 前端 | 无构建的经典脚本（`web/`）+ Canvas 2D 图形层 + DOM 覆盖层 |
| 富文本 | Milkdown Crepe（帖子编辑器），esbuild 预打包为 `web/vendor/milkdown.js` |
| 协作 | Yjs（`web/vendor/crdt.js` + 服务端 `Y.Doc`） |
| 后端 | Node.js ≥ 24、Fastify 5、`ws`、`node:sqlite`、`nodemailer`、`@fastify/static` |
| 存储 | 单个 SQLite 文件 + `uploads/` 图片目录 |
| 部署 | 单进程；Docker 镜像或直接 `node server/src/server.js` |

```
浏览器 (web/)
  editor.html / landing.html
  core.js   纯逻辑：模型、实例树、投影、布局、Diff
  editor.js  Canvas 渲染、交互、状态、网络、面板
  vendor/   milkdown.js (MyMilkdown) · crdt.js (MyCRDT)
        │ HTTPS JSON + Cookie 会话        │ WebSocket /ws
┌───────▼─────────────────────────────────▼────────────┐
│ server/src（Fastify 单进程）                          │
│  路由 → 领域服务 → CRDT/房间 → SQLite + uploads       │
└──────────────────────────────────────────────────────┘
```

## 2. 代码结构

### 2.1 仓库顶层

| 路径 | 职责 |
|---|---|
| `web/` | 生产前端（静态站点），由后端直接静态托管 |
| `tools/bundles/` | 浏览器 vendor 包的构建工程：Milkdown 编辑器与 Yjs/CRDT 两个入口 |
| `shared/yjs-model.js` | 前后端共用的 Yjs 投影：hydrate / project / sync |
| `server/src/` | 后端全部代码 |
| `server/test/` | HTTP/WS 集成冒烟测试 |
| `server/scripts/` | `backup.mjs`、`restore-drill.mjs` |
| `config/` | `env.example`（模板）与 `env`（本地私有，600、不入库） |
| `docs/` | 本目录 |

### 2.2 后端模块

| 模块 | 职责 |
|---|---|
| `server.js` | 进程入口：建 app → listen → 启动过期清理定时器 |
| `server/src/app.js` | 装配：安全头、路由注册、静态资源、WebSocket（`createApp()`；`app` 指 Fastify 实例，与前端 `editor.js` 无关） |
| `config.js` | 环境变量 / `config/env` / 启动校验 / 派生配置 / 限额 |
| `db.js` | SQLite schema、共享读取查询 |
| `lib/` | id/哈希/Cookie 解析；日志接缝；文档结构校验 |
| `security/` | 可信 Host、`publicBase`、WS Origin；限流；安全响应头 |
| `auth/` | 密码（scrypt）、会话、角色、验证邮件 |
| `services/` | access / documents / snapshots / uploads / users / guest / oauth / ai-usage / admin-stats / feedback / health |
| `realtime/` | `bus`（房间与广播）、`crdt`（Y.Doc 与落库）、`ws`（协议处理） |
| `ai/` | 供应商客户端（OpenAI/Anthropic 方言，`askAI` 返回文本 + 用量）+ 本地兜底与结果清洗 |
| `routes/` | auth / oauth / guest / documents / snapshots / feedback / ai / admin / system |

依赖只能自上而下：

```
routes → services / ai / realtime
services → db / auth / security / lib / realtime
realtime → db / security / lib
auth / security / lib → config
db → config
```

- 领域服务不接收 `req/reply`；需要通知在线客户端时用 `realtime/bus.js`，不直接引用 `ws.js`。
- 新增配置：`config.js` 读取并校验 + `config/env.example` 注释；业务模块只引用导出值。
- 新增路由：写进对应 `routes/*.js` 的 `register*Routes(app)`，在 `server/src/app.js` 注册。

### 2.3 前端文件

| 文件 | 职责 |
|---|---|
| `editor.html` | 编辑器页：工具栏、面包屑、HUD、全部弹窗/面板 DOM |
| `landing.html` + `landing.js` | 未登录介绍页（功能、试用、登录/注册、订阅占位）；服务端按 `nouscanvas_lang` Cookie / `Accept-Language` 预渲染 `<html lang>` / `<title>` / description，未执行 JS 的爬虫也能拿到正确语言 |
| `admin.html` + `admin.js` | 管理员统计页 `/admin`：KPI 卡片、增长曲线（内联 SVG）、AI 调用明细 |
| `core.js` | 纯逻辑内核（全局 `MM`）：模型、实例树、投影、布局、Diff、命令、History |
| `editor.js` | 渲染与交互（全局状态 `state`）、自动保存、WS/CRDT、快照、AI、账号 UI |
| `i18n.js` | 中英文文案，`window.T()`；缺失翻译回退中文源文案；静态标记用 `data-i18n` / `data-i18n-title` / `data-i18n-placeholder` / `data-i18n-aria` / `data-i18n-content` |
| `vendor/` | 预打包产物 + KaTeX 字体，运行时不依赖 CDN |

构建（只有 vendor 需要）：

```bash
cd tools/bundles
npm ci
npm run build:all   # → web/vendor/milkdown.js + crdt.js
```

## 3. 数据模型

### 3.1 文档（JSON）

```json
{
  "rootId": "root",
  "nodes": {
    "root": {
      "id": "root", "parentId": null, "text": "中心主题",
      "post": "", "tags": [], "children": ["n1"], "refs": [], "collapsed": false
    }
  }
}
```

| 字段 | 说明 |
|---|---|
| `children` | 普通子节点（有序，子节点的 `parentId` 指向父节点） |
| `refs` | 引用子节点：指向已有节点，展示其内容与子树，但**不改变**目标的父节点 |
| `tags` | 节点标签（搜索、过滤、AI 报告使用） |
| `post` | 节点详细内容，Markdown 字符串 |
| `collapsed` | 折叠状态（视图状态，不进入 Diff） |

`children + refs` 使文档成为 **DAG**。渲染/布局前会展开为**实例树**：每个放置位置是一个实例（路径 id，如 `root#0#1`），布局、命中、聚焦、面包屑都基于实例；内容仍共享 `nodeId`。引用前用 `wouldCreateCycle` 防环，投影时再用祖先栈与实例上限兜底。

### 3.2 SQLite 表

数据库默认在 `server/data/nouscanvas.db`。schema 在 `db.js` 中一次性创建；**不做列迁移**——项目尚未上线，只支持空数据目录/新库。

| 表 | 用途 |
|---|---|
| `documents` | 文档 JSON、`revision`、`owner_id`、`title`、`updated_at` |
| `snapshots` | 快照（gzip JSON）、`seq`/`parent_id`/`hash`/作者/stats |
| `users` | 账号；角色由 `is_guest` / `is_admin` / `email_verified` 派生；`lang` 记住界面/邮件语言 |
| `sessions` | 会话令牌（只存 sha256）；`expires_at` 有索引，启动与定时清理过期行 |
| `document_members` | 文档成员与角色（`owner` / `editor`） |
| `document_invites` | 按邮箱的待接受邀请；`token` 是公开邀请链接的能力凭证（接受后失效） |
| `uploads` | 图片 → 文档归属（用于鉴权与删除清理） |
| `guest_upgrades` | 邮箱验证开启时，沙盒升级的待应用凭据 |
| `oauth_accounts` | 第三方身份 → 用户（多对一，同一邮箱只保留一个账号） |
| `oauth_states` | OAuth state（只存哈希，一次性、10 分钟过期） |
| `email_verification_tokens` | 邮箱验证令牌（只存哈希，24 小时） |
| `feedback` | 用户反馈；`doc_id`/`doc_title`/`page` 是提交时的现场快照，不是外键，文档或沙盒删除后仍保留 |
| `ai_calls` | 每次 AI 调用：用户、功能（kind）、方言/模型、成功与否、上游状态码、token、耗时、错误 |
| `visits` | 前台 HTML 页面打开记录：PV 每行一次；UV 由匿名访客 cookie `nouscanvas_vid` 的 SHA-256 每日去重。不存 IP/UA，保留约 400 天后惰性清理 |

上传文件平铺在 `server/data/uploads/`，**文件名就是 `uploads.id`**；`GET /uploads/:file` 先查表拿到 `document_id`，再做成员校验，因此路径本身不承载权限。

启动时 `reconcileUploads()` 会对账：

- 行在、文件不在（或所属文档已删除）→ 删除该行；
- 文件在、行不在，但被某个文档的 post 引用 `/uploads/<id>` → 恢复归属到该文档；
- 文件在、无人引用 → 移到 `uploads/orphans/` 保留待人工处理，不自动删除。

上传写文件后如果数据库插入失败，会立即删除已写入的文件，避免产生孤儿。

### 3.3 Yjs 结构（仅实时同步层）

```
meta:  Y.Map { rootId }
nodes: Y.Map<nodeId, Y.Map { id, parentId, collapsed,
                             text: Y.Text, post: Y.Text,
                             tags: Y.Array<string>,
                             children: Y.Array<string>,
                             refs: Y.Array<string> }>
```

快照库**不存 Yjs 二进制**：提交快照时从 Y.Doc 投影回普通 JSON。这样快照、Diff、预览都不依赖 CRDT。

## 4. 前端架构

### 4.1 加载顺序

```html
i18n.js → core.js → vendor/crdt.js → editor.js
```

全部是经典脚本，通过 `window.T` / `window.MM` / `window.MyCRDT` 通信；`editor.js` 的 `state` 对象承载全部 UI/网络状态。

### 4.2 渲染管线

```
doc → buildInstanceTree（DAG → 实例树）
    → applyView（聚焦 / 层级 / 折叠 / 标签过滤）
    → filterVisibleNodes → 布局（right / balanced）
    → Canvas 绘制（节点、连线、引用虚线、选区、他人选中描边）
```

- `core.js` 只负责“算”，`editor.js` 只负责“画”，文字编辑用绝对定位的 DOM 输入框覆盖在 Canvas 上。
- `requestAnimationFrame` + 脏标记合并重绘；HUD 显示布局耗时/FPS（`?hud=0` 可关）。

### 4.3 主要交互

| 能力 | 入口 |
|---|---|
| 键盘建树 | `Tab` 子节点、`Shift+Tab` 引用、`Enter` 同级、`F2` 改名、`Delete` 删除、方向键移动 |
| 结构编辑 | 拖拽改父子/排序、框选与多选、子树复制/剪切/粘贴 |
| 视图 | 向右逻辑图/左右平衡、显示层级、聚焦节点、面包屑回退、缩放到光标、适配视图 |
| 节点内容 | 右键「编辑帖子…」（Milkdown：表格/代码/图片/LaTeX）、「标签…」 |
| 查找 | `Cmd/Ctrl+F` 搜索：名称关键词（AND）+ 标签包含/排除 |
| 标签过滤 | 「显示 → 按标签过滤…」，条件显示在导航栏，可随时删除 |
| 快照 | 工具栏「历史」：保存快照、列表、只读预览、恢复到工作区、两快照对比（结构 + 帖子行级） |
| AI | 工具栏「AI」：总结、生成报告、文字生成导图、自然语言修改当前图 |
| 账号 | 登录/注册、第三方登录、试用倒计时、未验证倒计时、文档列表、成员/邀请 |
| 其他 | 访问历史面板、演示模式 `?demo=1`、中英文切换、可拖动弹窗 |

### 4.4 只读预览

预览历史快照时 `state.readOnly` 生效：编辑命令、拖拽、粘贴、帖子保存、自动保存全部禁用；收到普通 `doc` 广播不覆盖预览，只提示“工作区已更新”。退出预览重新拉取当前工作区。预览横幅和快照列表提供「恢复」入口（见 7.5）。

## 5. 实时协作与离线

### 5.1 协议（`/ws`，JSON）

```text
C→S  { type: "join", docId, clientId, color }
S→C  { type: "welcome", clientId, connId, docId, role, user, revision }
S→C  { type: "presence", docId, users: [{ clientId, userId, name, color, selection }] }

C→S  { type: "presence", selection: { nodeId, iid?, text } | null }
C→S  { type: "yjs-sync",   update: "<base64 full state>", seq? }
C→S  { type: "yjs-update", update: "<base64 delta>",      seq? }
S→C  { type: "yjs-state",  docId, update: "<base64>", revision }
S→C  { type: "yjs-update", docId, update: "<base64>", connId }
S→C  { type: "yjs-ack",    docId, seq }

S→C  { type: "doc",      docId, revision, updatedAt, crdt?, restored?, epoch?, snapshotSeq?, clientId?, connId? }
S→C  { type: "snapshot", docId, ...snapshot }
S→C  { type: "doc-deleted", docId }
S→C  { type: "error", error }
```

- 连接时必须已登录（Cookie）；`join` 校验文档成员关系，无权限关闭连接（4403）。
- 浏览器连接还要通过 `Origin` 校验；消息上限 1 MiB，30s ping 清理半开连接。
- presence 与 Yjs 分离：在线/选中仍是普通 JSON，没有使用 Yjs awareness。
- 选中同时携带实例 id `iid`（`root` / `root#0#1` 这类由文档结构推导出的 id，跨客户端一致）：同一节点被引用后画布上有多个实例，接收方优先按 `iid` 画他人选中框，找不到（旧客户端、被折叠/过滤隐藏）再回退到按 `nodeId` 匹配的第一个可见实例。

### 5.2 同步流程

1. 客户端读取 `localStorage['nouscanvas.yjs.<docId>']`；没有则先用 `GET /api/documents/:id/content` 的 JSON 初始化。
2. `join` 后发送 `yjs-sync`（本地完整状态）。
3. 服务端懒加载该文档的 `Y.Doc`：客户端状态非空则合并；为空则从 SQLite JSON 水合（避免双方重复 hydrate 产生 Map key 冲突）。
4. 服务端把合并后的**增量**广播给同文档其他连接，并回 `yjs-state`。
5. 本地编辑：把普通文档投影的字段差异写入 Y.Doc（文本用公共前后缀计算增删，`children/refs` 用 LCS 保留顺序），产生 `yjs-update`。
6. 服务端 120ms 去抖把 Y.Doc 投影回 JSON 写入 `documents`，并广播 `doc`（CRDT 客户端只更新 revision，不重载文档）。
7. 快照提交直接读当前 Y.Doc 投影，因此包含尚未落库的最新改动。

### 5.3 离线与撤销

- 每个 Yjs update 写入 localStorage；重连发送完整状态后由服务端合并。
- `Y.UndoManager` 的 `trackedOrigins = new Set(['local'])`：只撤销本机操作，远端更新不进入本地撤销栈。
- 只读预览期间仍接收并合并普通远端更新到 Y.Doc，但不覆盖预览内容，退出时再从 Y.Doc 投影回工作区。
- 快照恢复例外：服务端重建 Y.Doc 并广播 `restored`，客户端会清空本地缓存、退出预览并重新同步。
- 已知限制：帖子编辑器（Milkdown）尚未直接绑定 `Y.Text`，远端改动正在编辑的帖子时需要重开；localStorage 容量有限，大文档后续应换 IndexedDB。

## 6. 账号、权限与试用

### 6.1 角色

| role | 含义 | 生命周期 |
|---|---|---|
| `guest` | `/try` 访客沙盒 | 默认 2h，到期删除文档与账号 |
| `unverified` | 邮箱注册但未点确认链接 | 默认 48h，到期删除账号与文档 |
| `verified` | 已验证邮箱账号 | 长期 |
| `admin` | `NOUSCANVAS_ADMIN_EMAILS` 中的账号 | 长期 |

角色不落库，由 `is_guest` / `is_admin` / `email_verified` 计算（`auth/roles.js`）。

`admin` 目前只多出管理入口，没有其它特权：页面 `GET /admin`（非管理员 302 回 `/`）、
`GET /api/admin/stats` 与 `GET /api/admin/users`（未登录 401、非管理员 403），以及
`POST /api/admin/users/:id/send-verification`（为未验证账号补发验证邮件）。数据来自
`services/admin-stats.js` 与 `services/users.js` 的只读查询。

### 6.2 会话与邮箱验证

- 注册：`POST /api/auth/register`，邮箱小写归一、用户名/邮箱唯一、密码 8–200 位，`scrypt` + 随机盐。
- 会话：HttpOnly `nouscanvas_session` Cookie，`SameSite=Lax`，服务端只存令牌 sha256。
  - Cookie 的 `Max-Age` 与会话行 TTL 一致：正式账号 30 天，沙盒用沙盒 TTL（`min(TTL, 30 天)`）。
  - 每账号最多保留 `NOUSCANVAS_MAX_SESSIONS_PER_USER`（默认 20）个会话，超出时丢弃最旧的。
  - 过期行在启动时、以及每 `NOUSCANVAS_GUEST_SWEEP_MS`（默认 30 分钟）清理；带着过期令牌访问会顺手删掉该行。
- 邮箱验证默认**关闭**（注册即登录、不发邮件）；`NOUSCANVAS_EMAIL_VERIFICATION=1` 时：
  - 注册后以 `unverified` 角色进入，右上角倒计时；
  - 24 小时一次性令牌，点击 `/api/auth/verify-email` 后转为已验证；
  - 未点击则 `NOUSCANVAS_UNVERIFIED_TTL_HOURS`（默认 48h）后账号与文档一起被清理。
- 生产环境开启验证时必须配置 SMTP 与 `NOUSCANVAS_PUBLIC_URL`；开发环境没有 SMTP 时链接写入 `server/data/outbox/` 并打印到日志。
- 邮件语言跟随用户选择：注册/登录/访客升级的请求体 `{ "lang": "zh" | "en" }` 会写入 `users.lang`；验证邮件按它渲染，补发时优先用请求语言、否则用已存语言。SMTP 与开发 outbox 均写 `to=` / `subject=` / `link=`。
- 语言选择持久化：`requestLang(req, explicit)` 按「显式参数 → `nouscanvas_lang` Cookie → `Accept-Language` → en」解析。首次访问任意 HTML 页面且没有该 Cookie 时，`app.js` 全局钩子按 `Accept-Language` 自动写入 `nouscanvas_lang`（前端 `i18n.js` 在没有 Cookie 时也会按 `navigator.languages` 自动写入并迁移旧 `localStorage['nouscanvas.lang']`）；主动切换语言或功能页 / 开发者页的 `?lang=zh|en` 链接会更新同款 Cookie（Path=/、SameSite=Lax、一年），站内页面保持固定直到重新选择。登录/退出只处理会话 Cookie，不改写语言 Cookie。
- 重复用同一邮箱注册时响应保持统一（不暴露账号是否存在）；若该地址是未验证账号，会按重发限流（3 次/15 分钟）真实补发一封新链接，旧链接立即失效——这样首次邮件丢失后重新提交表单也能恢复。已验证账号与纯用户名冲突不会发信。
- 每次邮件投递都会写一行服务器日志（`docker compose logs` 可见）：成功为 `[mail] <kind> sent to=... id=<SMTP messageId> subject="..."`，开发 outbox 为 `[mail] <kind> outbox ...`，失败为 `[mail] <kind> failed to=...: <原因>`。`id` 只代表 SMTP 已接收，不保证送达收件箱。
- 仅第三方注册的账号没有可用密码：邮箱登录返回 `409 { code: "use_third_party", providers }`。

### 6.3 第三方登录

- 提供商：Google / Apple / WeChat / QQ / Feishu / DingTalk；只有配置了 `NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID` + `_CLIENT_SECRET` 才启用。
- 授权码流程：`/api/auth/oauth/:provider/start` → 回调；state 同时存 Cookie 与数据库（哈希、一次性、10 分钟）。
- 同一邮箱已有账号时自动关联到该账号（`oauth_accounts`），不产生重复用户；第三方身份视为已验证。
- 未提供邮箱的提供商使用 `<provider>-<subject>@oauth.invalid` 占位地址。
- `NOUSCANVAS_OAUTH_MOCK=1` 提供不访问网络的测试提供商。

### 6.4 文档、成员与邀请

- 权限：`owner`（读/写/邀请/改名/删除文档）、`editor`（读/写）；非成员一律 403。
- 邀请按邮箱：对方已有账号则直接成为 `editor`；否则写入 `document_invites`，按邀请者的 `users.lang` 发送邀请邮件，并生成可复制的 `/?invite=<token>` 链接。
- 邀请链接由 `GET /api/invites/:token` 解析（无需登录），落地页自动填入被邀请邮箱并切到注册/登录；对方注册并完成验证后自动接受邀请，链接随即失效。
- 拥有者在分享面板可以复制每条待接受邀请的链接（通过 IM 发给对方），不必依赖邮件送达。
- 新账号没有文档时自动创建默认文档 `My Nous`；不存在跨账号的共享/旧文档。
- 所有内容、快照、CRDT、上传都按 `:docId` 做成员校验。

### 6.5 试用沙盒 `/try`

- 访客是一条普通 `users` 记录（`is_guest=1`），因此所有既有鉴权路径原样复用。
- 创建/复用：`POST /api/guest/session`；会话有效期 `min(TTL, 30 天)`；起始文档带标签、引用和帖子示例。示例文档与访客显示名按界面语言生成：优先请求体 `{ "lang": "zh" | "en" }`，其次 `Accept-Language`，默认英文。
- 限制（`403 { code: "guest_restricted" }`）：邀请成员、上传附件、AI（除非 `NOUSCANVAS_GUEST_AI=1`）；文档数上限默认 3（`409 guest_doc_limit`）。
- 原地升级：顶部「注册保存」及所有限制提示会跳到首页登录卡（`/?upgrade=1&next=...`），注册时调用 `POST /api/guest/upgrade`，把同一 `user_id` 改成正式账号，文档/快照/成员关系全部保留，并换成正式账号的 30 天会话。
  - 邮箱验证关闭：立即升级。
  - 邮箱验证开启：凭据暂存 `guest_upgrades`，点确认链接后才应用（避免抢占他人邮箱）。
- 直接登录已有账号：邮箱/第三方登录成功时调用 `claimGuestDocuments(guestId, accountId)`，把当前浏览器沙盒拥有的文档转给该账号并删除沙盒行；因此「先用 guest 编辑、再登录」不会丢内容。若在升级表单里填了已注册的邮箱，接口返回 `409 { code: "account_exists" }`，首页会切到登录模式并提示直接登录。
- 清理：启动时与每 `NOUSCANVAS_GUEST_SWEEP_MS`（默认 30 分钟）删除过期沙盒的文档、快照、上传、会话和账号；同一周期也清理过期的 `sessions` 行（正式账号的旧会话不会永久堆积）；`feedback` 保留。

### 6.6 安全边界

- 验证链接与 OAuth 跳转只使用 `NOUSCANVAS_PUBLIC_URL`（生产必填）；未配置时只有回环主机（开发）能生成链接，不信任请求 `Host`。
- 登录/注册/重发验证/AI/试用按账号或 IP 限流（进程内固定窗口）。
- 全站安全响应头：CSP、nosniff、X-Frame-Options、Referrer-Policy，HTTPS 时 HSTS。
- 上传按魔数校验图片；SVG 走形状白名单，返回时加 sandbox CSP；单张 ≤ 10MB。
- AI 返回的文档会清洗：过滤保留键（`__proto__` 等）、断链、断父子关系与环。
- 文档/节点/快照/WS 消息均有上限（见第 10 节）。

## 7. 快照历史与 Diff

> 定位：类似 Git 的「提交 / 历史 / 回看 / 对比 / 恢复」。可以把旧快照恢复为当前工作区（覆盖前提示）；**不提供快照导出**，不引入分支与合并。

### 7.1 语义

- 「保存快照」= 服务端抓取当前工作区（优先取内存中的 Y.Doc）生成不可变快照。
- 提交**不修改**工作区，不影响正在编辑的人；只广播 `snapshot` 事件刷新历史面板。
- 「恢复」= 用某个快照**覆盖当前工作区**（未保存改动会丢失），并同步给所有在线协作者；快照列表本身不变，恢复后仍可再选其他快照。
- 历史是线性的：`seq` 在文档内自增，`parent_id` 指向同文档上一条。
- 快照恢复只覆盖文档内容，不能恢复账号/权限/上传文件；数据库备份见 `docs/backup.md`。

### 7.2 存储与接口

`snapshots` 表存 gzip 压缩的完整文档 JSON、规范化 JSON 的 sha256 前 12 位、相对父快照的 `stats`（nodes/posts/added/removed/changed）。

```text
POST /api/documents/:docId/snapshots       body { message }（≤200 字）
GET  /api/documents/:docId/snapshots?limit=50&before=<seq>
GET  /api/documents/:docId/snapshots/:id   返回元信息 + doc 快照
POST /api/documents/:docId/snapshots/:id/restore   恢复该快照（见 7.5）
```

每文档最多 500 个快照；提交使用 `BEGIN IMMEDIATE` 保证 `seq` 连续。恢复不新增快照。

### 7.3 Diff

- 结构 Diff（`MM.diffDocuments`）：按 `nodeId` 取并集，识别新增/删除/文本/帖子/移动/排序（children LCS）/引用变化；一个节点一条记录，`kinds` 可多选。`collapsed` 忽略。
- 帖子 Diff（`MM.diffPostLines`）：行级 LCS，公共前后缀优化，超长文本退化为整块替换。
- 前端拉取两份快照在浏览器内计算，没有服务端 diff 接口；对比页可任选「当前工作区」或任意两个快照，并可定位到画布节点。

### 7.4 只读预览

流程：拉取快照 → `state.doc = snapshot` 并重算布局 → 进入 `readOnly` → 横幅「只读预览 · 恢复此快照 · 返回当前」。退出时重新拉取工作区。预览期间收到普通 `doc` 广播只提示“工作区已更新”，不覆盖预览，也不触发自动保存；收到 `restored` 广播则退出预览并重新加载。

### 7.5 恢复旧快照

- 入口：快照列表的「恢复」按钮，或预览横幅的「恢复此快照」。
- 客户端先 `confirm` 明确提示：**会用该快照覆盖当前工作区，未保存的改动会丢失，并同步给所有协作者**；建议先保存当前快照。
- 服务端把快照写入 `documents`（`revision + 1`），并用快照重建该文档的 `Y.Doc`，然后广播 `{ type: "doc", restored: true, snapshotSeq }`。
- 所有客户端收到后清空本地 Yjs 缓存（localStorage + Y.Doc/UndoManager），重新拉取内容并重新同步；发起方用响应内容立即刷新，不等待广播。
- 恢复会提升该文档房间的“代次”：恢复前连接发来的增量更新会被丢弃，客户端重新 `yjs-sync` 后才继续接受，避免旧编辑把已覆盖的内容写回来。
- 权限：文档成员（owner/editor）均可恢复；恢复不新增快照，也不改变现有快照。

> 恢复是“覆盖工作区”的破坏性操作，和“保存快照”“只读预览”是三个独立动作。

## 8. AI

| 接口 | 作用 | 无可用 AI 时 |
|---|---|---|
| `POST /api/ai/summary` | 总结当前导图 | 内置规则生成摘要 |
| `POST /api/ai/report` | 展开为完整 Markdown 报告 | 内置规则展开全文 |
| `POST /api/ai/mindmap` | 文字 → 导图 | 按标题/列表/句子切分 |
| `POST /api/ai/edit` | 自然语言修改当前文档 | 无兜底，返回 502 |

- `AI_API_STYLE` 只决定**接口方言**：`openai`（`{base}/chat/completions`）或 `anthropic`（`{base}/v1/messages`）；具体服务商由 `AI_BASE_URL` 决定，密钥统一用 `AI_API_KEY`。
- 超时 20s，失败只记日志并回落到本地规则；`AI_DISABLED=1` 完全关闭外部调用。
- AI 修改结果必须通过结构清洗（`normalizeAIDoc`）：保留键过滤、断链修复、父子关系校验、去环，失败返回 502。
- 沙盒默认禁用 AI（`NOUSCANVAS_GUEST_AI=0`）；每个账号 30 次 / 5 分钟。
- 每次上游调用都写入 `ai_calls`（`services/ai-usage.js`）：功能、方言/模型、成功与否、上游状态码、token、耗时、错误摘要。`ok` 表示「拿到了可用文本」，超时/报错/空回复都算失败；上游没返回用量时 token 为空。AI 关闭（无密钥）不记录，避免统计里出现没发生的调用。启动时清理 180 天前的记录。
- 提示词与本地兜底都在 `ai/fallback.js`，便于单独调整。

## 9. API 一览

```text
系统
  GET  /api/health            存活探针：不碰任何依赖，只证明进程在响应
  GET  /api/ready             就绪探针：查 DB 读写、data/uploads 可写、磁盘余量、web 资源；
                              正常 200，异常 503 + checks（失败细节只进日志）
  GET  /api/capabilities      公开运行时开关（邮件验证/沙盒/TTL/OAuth 厂商 id，无 secret）
  GET  /api/auth/providers
  GET  /                      未登录/访客 → landing.html（页头按 Accept-Language 本地化）；正式账号 → 编辑器
  GET  /robots.txt            爬虫规则（动态生成，Sitemap 行使用 PUBLIC_URL / 本机回环地址）
  GET  /sitemap.xml           公开页面站点地图（/、/try、/features 及各功能页；绝对地址同样来自 PUBLIC_URL）
  GET  /features              功能总览页（服务端渲染，按 Accept-Language 输出中/英文完整 HTML）
  GET  /features/:slug        单个功能详情页（配图 + 功能特点/应用场景/优势，canonical/OG/JSON-LD；
                              内容在 server/src/content/features.js，渲染在 server/src/pages/features.js）
  GET  /developer             开发者 API 文档页（服务端渲染中/英文：快速开始、文档模型、接口一览、
                              真实响应示例、错误码、限制与并发语义；/developers 301 到此页）
  GET  /editor                编辑器页（未登录 302 到 /）
  GET  /try                   编辑器页（前端创建/复用一个沙盒会话）
  GET  /admin                 管理员统计页（非管理员 302 到 /）
  其他未知路径 → 404            （不再兜底返回 landing，避免任意 URL 被收录）

账号
  POST /api/auth/register
  POST /api/auth/login
  GET  /api/auth/me
  POST /api/auth/logout
  GET  /api/auth/verify-email?token=...
  POST /api/auth/resend-verification
  GET  /api/auth/oauth/:provider/start
  ALL  /api/auth/oauth/:provider/callback

试用
  POST /api/guest/session
  POST /api/guest/upgrade

文档
  GET    /api/documents
  POST   /api/documents
  PATCH  /api/documents/:docId
  DELETE /api/documents/:docId
  GET    /api/documents/:docId/content
  PUT    /api/documents/:docId/content
  POST   /api/documents/:docId/nodes           节点级新增（见 9.1）
  PATCH  /api/documents/:docId/nodes/:nodeId   节点级修改/移动（见 9.1）
  DELETE /api/documents/:docId/nodes/:nodeId   删除节点及其子树（见 9.1）
  GET    /api/documents/:docId/members
  POST   /api/documents/:docId/invites
      已有账号直接加入；未注册则记录邀请 + 发邀请邮件，返回 invitePath / emailSent
  GET  /api/invites/:token
      公开解析邀请 token（邮箱、文档标题、邀请人、hasAccount），已接受/无效 404
  POST   /api/documents/:docId/upload
  GET    /uploads/:file

反馈（需登录；沙盒账号每小时 3 条）
  POST /api/feedback           message + 可选的 docId/docTitle/page（现场快照，不校验文档）

快照
  POST /api/documents/:docId/snapshots
  GET  /api/documents/:docId/snapshots
  GET  /api/documents/:docId/snapshots/:id
  POST /api/documents/:docId/snapshots/:id/restore

AI
  POST /api/ai/summary | /report | /mindmap | /edit

管理（仅 NOUSCANVAS_ADMIN_EMAILS；未登录 401、非管理员 403）
  GET /api/admin/stats?days=30
      用户（总数/已验证/未验证/沙盒/管理员/近 7 天登录）、文档、快照、图片、反馈、
      AI 调用（总量/失败/今日/近 7 天/token/平均耗时/按功能），
      最近 N 天（1–365，默认 30）按本地日期聚合的增长曲线，
      访问量（PV/UV：今日/近 7 天/总量、按页面、每日 PV+UV 序列；UV 按匿名访客 cookie 的哈希每日去重），
      以及主机当前值：数据目录所在分区磁盘、内存（Linux 用 MemAvailable，macOS 用 vm_stat）、
      CPU 利用率（短窗口采样）+ 核心数/负载
  GET /api/admin/feedback?limit=50&before=&beforeId=
      反馈清单（倒序，游标为 created_at + id；limit ≤ 200）
  GET /api/admin/users?limit=20&offset=0
      账号分页（按注册时间倒序，含访客；limit ≤ 100），附注册时间与最近登录时间
  POST /api/admin/users/:id/send-verification
      为未验证账号补发验证邮件；访客/已验证 409，账号不存在 404；
      开发环境无 SMTP 时返回 devVerificationUrl（同时写入 outbox）
```

### 9.1 节点级修改（HTTP nodes API）

面向脚本、自动化与导入工具的节点级 CRUD，不替换整份文档；鉴权与 `PUT /content` 相同（会话 cookie + 文档成员）。

```text
POST   /api/documents/:docId/nodes            新增子节点（201）
         body { parentId, text, index?, id?, tags?, refs?, post?, collapsed? }
PATCH  /api/documents/:docId/nodes/:nodeId    修改字段与/或移动节点（200）
         body 任意子集 { text, post, tags, refs, collapsed, parentId, index }
DELETE /api/documents/:docId/nodes/:nodeId    删除节点及其子树（200，返回 deleted[]）
```

- 字段：`parentId` 必须是已有节点；`children` 表示所有权（子节点 `parentId`），`refs` 是引用边（DAG，不改变 `parentId`）；`collapsed` 为布尔；`tags` 接受数组或逗号分隔字符串并去重；`refs` 必须是已有节点 id、去重、禁止自引用和成环；`index` 为插入/重排位置（`0..len`）。
- 响应：`{ ok: true, node, revision, updatedAt }`（DELETE 为 `{ ok, deleted, revision, updatedAt }`）；错误为 `{ error, code }`：400（`invalid_text` / `invalid_post` / `invalid_tags` / `invalid_refs` / `invalid_collapsed` / `invalid_parent` / `invalid_index` / `invalid_id` / `unknown_field` / `invalid_body` / `ref_cycle` / `cycle`）、404（`node_not_found` / `parent_not_found` / `document_not_found`）、409（`duplicate_id` / `root_immovable` / `root_not_deletable` / `node_limit`）、413（`document_too_large`）。
- 删除是子树级的（只沿 `children` 递归，`refs` 不拥有节点），同时从所有剩余节点的 `children`/`refs` 中清掉被删 id；根节点不可移动、不可删除。
- 写入复用 `saveDocumentContent`：先取最新视图（内存 Y.Doc 优先，否则 DB），改完校验 `validDocContent` 与 8 MiB JSON 上限，再更新 DB revision、同步服务器 Y.Doc 并广播 `yjs-update` + `doc`，与 `PUT /content` 是同一条持久化/协作路径；可选请求头 `X-Client-Id` / `X-Conn-Id` 透传给广播，用于抑制发起连接自己的 echo。
- 并发语义：读-改-写（last-write-wins）作用在当前文档投影上；与编辑器 WS 同时修改同一节点时后写覆盖；暂无 ETag / If-Match 条件写或批量原子事务（需要时可在 `services/nodes.js` 之上加批量入口）。
- 分层：纯树规则在 `server/src/lib/document-model.js`（无 I/O，可单测）；读取/持久化/广播在 `server/src/services/nodes.js`；HTTP 鉴权与状态码映射只在 `server/src/routes/nodes.js`。

## 10. 资源限额与限流

| 限额 | 值 |
|---|---|
| 单文档节点数 | 10 000 |
| 单文档 JSON | 8 MiB |
| 每账号文档数 | 200（沙盒默认 3） |
| 每文档快照数 | 500 |
| 每账号会话数 | 20（`NOUSCANVAS_MAX_SESSIONS_PER_USER`） |
| WebSocket 消息 | 1 MiB |
| Yjs update（base64） | 1.4 MB |
| 上传图片 | 10 MB |
| AI 编辑输入文档 | 120 000 字符 |

限流（进程内固定窗口）：登录 10 次/5 分钟/账号 + 60 次/5 分钟/IP；注册 20 次/小时/IP；重发验证 3 次/15 分钟/邮箱 + 10 次/小时/IP；管理员补发验证 5 次/15 分钟/目标账号；AI 30 次/5 分钟/账号；OAuth 启动 30 次/5 分钟/IP；沙盒创建 20 次/小时/IP + 500 次/天；沙盒升级 10 次/小时/IP。

## 11. 测试

```bash
cd server
npm run test:config     # 配置优先级、必选缺失退出码、错误文案
npm run test:auth       # 注册登录、成员权限、邀请、上传、快照、删除
npm run test:email-off  # 关闭邮箱验证时的注册/登录/重发
npm run test:guest      # 沙盒创建/复用、限制、额度、升级、过期清理
npm run test:oauth      # 第三方登录、账号关联、四种角色、过期清理
npm run test:ai         # OpenAI/Anthropic 两种方言与自动推断
npm run test:admin      # /admin 访问控制、统计聚合、访问计数、ai_calls 成功/失败记录
npm run test:admin-users # 管理后台用户分页、补发验证邮件、访客/已验证/未知账号处理
npm run test:invite     # 验证/邀请邮件语言、邀请链接解析、注册后自动接受邀请
npm run test:landing    # 首页、/editor、/try 与登录后入口
npm run test:uploads    # 上传/删除、启动对账、未引用文件移入 orphans
npm run test:snapshots  # 快照提交/列表/详情/恢复、WS 事件、恢复后旧增量被丢弃
npm run test:nodes      # 节点级 HTTP API：增/改/移动/删子树、引用清理、环与根保护、权限
npm run test:session    # cookie 属性、每账号会话上限、过期会话扫描
npm run test:feedback   # 反馈提交、沙盒限流、管理员清单与游标分页
npm run test:health     # liveness/readiness/capabilities，只读目录时 ready 503

# ws/crdt 需要先启动一个临时实例：
PORT=8893 NOUSCANVAS_DATA_DIR=/tmp/nouscanvas-test AI_DISABLED=1 npm start
NOUSCANVAS_BASE=http://127.0.0.1:8893 npm run test:ws
NOUSCANVAS_BASE=http://127.0.0.1:8893 npm run test:crdt
```

前端内核自测：`./web/run-tests.sh`（布局、投影、引用、History、Diff）。

## 12. 已知限制

- 历史可查看/对比/恢复到工作区；**恢复会覆盖当前工作区**，且不能恢复账号/权限/上传文件。
- 没有快照导出，也没有图片/PDF/Markdown 导入导出，没有主题换肤。
- 单机单进程：没有多副本/集群，备份需自行定时（见 `backup.md`）。
- 桌面与手机/平板浏览器均可使用（按指针/宽度自动切换触控布局），没有原生客户端；功能最完整的仍是桌面端。
- 没有找回密码、成员移除/转让、文档回收站。
- 管理页的 AI 历史从引入 `ai_calls` 的版本开始；`documents` 没有 `created_at`，所以文档增长按 `updated_at`（最后修改）统计，只反映存量而不是严格的新建数。
- 帖子编辑器尚未与 `Y.Text` 双向绑定；远端改动正在编辑的帖子时需重开。
- 离线缓存用 localStorage，大文档后续应换 IndexedDB。
- 只提供多文档 API；没有单文档兼容接口，也没有旧数据迁移层。
- HTTP 节点 API 是读-改-写（同一节点与 WS 并发编辑时 last-write-wins），没有条件写（ETag/If-Match）或批量原子事务；批量导入需多次调用或自行用 `PUT /content` 整篇替换。
