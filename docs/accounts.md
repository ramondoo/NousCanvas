# P4 多文档 + 账号 + 分享

> 状态：**MVP 已实现**
> 账号：邮箱 + 用户名 + 密码；无匿名账号。
> 文档：一个账号可拥有/加入多个文档；只有成员能访问。
> 邀请：拥有者按邮箱邀请；未受邀用户访问返回 403。

## 1. 账号

- 注册：`POST /api/auth/register` `{ email, username, password }`
  - 邮箱小写归一，用户名/邮箱唯一（大小写不敏感）
  - 密码最少 8 位，`scrypt` + 随机盐保存
  - **不发送验证邮件**（当前没有 SMTP 配置）；邮箱仅作为登录标识
- 登录：`POST /api/auth/login` `{ email, password }`
- 当前用户：`GET /api/auth/me`
- 退出：`POST /api/auth/logout`
- 会话：随机 32 字节 token，HttpOnly `mymind_session` Cookie，30 天；服务端只存 token 的 sha256
- 首个注册用户会**认领旧的 `shared` 文档**（`owner_id IS NULL` 时）；之后注册的用户创建自己的默认文档
- 登录/注册时自动接受待处理邀请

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
- 该邮箱注册或登录时自动加入文档并标记 accepted
- 已存在的账号会直接加入 `document_members`（状态 `added`）
- 被邀请者会在文档列表看到该文档
- 非 owner 调用邀请接口返回 403
- 当前没有邮件通知；邀请在对方下次注册/登录时生效

## 4. 权限与实时协作

- WebSocket 握手读取 Cookie 验证会话；`join` 必须带 `docId` 并校验成员关系
- presence 按文档隔离；未授权的 `join` 关闭连接（4403）
- Y.Doc 按 `docId` 维护；一个文档的 CRDT 更新只广播给该文档在线成员
- 图片：`uploads` 表记录 `document_id`；`GET /uploads/:file` 需要登录且是该文档成员
- 旧版 `shared` 图片在启动时自动映射到 `shared` 文档

## 5. 兼容与迁移

- `documents` 增加 `owner_id` / `title`；旧 `shared` 保留
- 第一个新注册账号认领 `shared`（标题默认“我的思维导图”），原有节点/版本/帖子/图片继续可用
- 旧 `/api/document`、`/api/upload` 保留但要求登录且能访问 `shared`
- 旧 PUT 仍会同步到该文档 Y.Doc，但新客户端不再使用 PUT

## 6. 安全边界

已做：
- HttpOnly 会话 Cookie、SameSite=Lax
- 密码 scrypt + salt
- 所有文档/版本/上传/WS 成员校验
- 上传文件按文档归属鉴权

暂未做：
- 邮箱验证、找回密码、邮件通知（需要 SMTP/邮件服务）
- CSRF token（当前依赖 SameSite=Lax + JSON 同源）
- 登录限流/验证码
- 成员移除、转让拥有者、文档删除
- 多角色（当前 owner/editor）
- 审计日志

## 7. 测试

```bash
cd server
npm run test:auth
```

覆盖：
- 未登录 401
- 注册/登录 Cookie
- 创建多文档
- 邀请未注册邮箱 → 注册后自动加入
- 未受邀访问 403
- 非 owner 邀请 403
- 上传图片只有成员可读
- 版本提交/列表需要成员权限
- 旧 `shared` 首次注册认领
