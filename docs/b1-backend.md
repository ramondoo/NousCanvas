# B1 后端持久化（单文档）

## 技术栈
Node 26 + Fastify 5 + @fastify/static + Node 内置 `node:sqlite`（SQLite）。
服务同时托管 `spike/` 静态页面与 API（同源，无 CORS）。

> 本机 npm 直连证书链异常（`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`），安装时用 `--strict-ssl=false`；已在 `server/.npmrc` 设置，仅本地开发使用，生产请改用受信任 CA。

## 运行
```bash
cd server
npm install --strict-ssl=false   # 首次
npm start
# 打开 http://localhost:8787/
```

## API
```
GET  /api/document            -> { schemaVersion, updatedAt, content | null }
PUT  /api/document            body { schemaVersion, content } -> { ok, updatedAt }
GET  /api/health              -> { ok: true }
```
存储：SQLite 表 `documents`，单行 `id='shared'`，`content` 为整份文档 JSON。
数据库文件：`server/data/nouscanvas.db`（已加入 .gitignore）。

## 前端行为（B1）
- 启动 `fetch /api/document`：有内容则加载；为空则生成 80 节点样例并立即保存。
- 文档变更（新增/删除/重命名/拖拽/粘贴/引用/撤销/折叠/生成）→ 防抖 800ms 自动 `PUT`。
- HUD 显示保存状态：`已保存 / 保存中… / 保存失败 / 离线`，并显示版本 `v m1s4`。
- 新节点 id 改为 **UUID**（多端不冲突）。

## 限制 / 下一步
- 目前是 **last-write-wins**：多人同时编辑会互相覆盖；没有实时推送。
- 单一共享文档，无账号/权限。
- 下一步 **B2**：SSE/WebSocket 广播 + 在线用户/光标 + 版本号；**B3**：Yjs CRDT 合并。
