# P3 CRDT（Yjs）实现说明

> 状态：**MVP 已实现**（多文档、账号鉴权、Node/Fastify + 原生 JS 客户端）
> 目标：并发编辑不互相覆盖、离线修改可合并、按本地用户撤销。
> 版本层仍保存可移植 JSON，不存 Yjs 二进制。

## 1. 指标与边界

已覆盖：

- 两个客户端同时修改不同节点 → 合并
- 两个客户端同时修改不同字段/文本 → 合并
- 断线/离线本地修改 → 重连后合并（localStorage 缓存）
- `Y.UndoManager` 按本地用户撤销/重做
- 版本提交从服务端当前 `Y.Doc` 投影 JSON 后保存
- 多文档（P4）：每个文档独立 Y.Doc、WS `join` 带 docId、成员鉴权
- 账号/成员权限（P4）：Cookie 会话、文档成员校验

暂未覆盖：

- 帖子编辑器与 `Y.Text` 的直接双向绑定；远端修改正在编辑的帖子时，编辑器内容需要重新打开才完全一致
- Yjs awareness 协议（在线/选中继续使用现有 JSON presence）
- IndexedDB（当前用 localStorage；大文档后续替换）
- 版本层不存 Yjs 二进制（按既定决策）

## 2. 数据模型

每个文档一个 `Y.Doc`：

```text
meta:  Y.Map { rootId }
nodes: Y.Map<nodeId, Y.Map {
  id, parentId, collapsed,
  text: Y.Text,
  post: Y.Text,
  children: Y.Array<string>,
  refs: Y.Array<string>
}>
```

投影后仍是原来的文档 JSON：

```json
{ "rootId": "r", "nodes": { "r": { "text": "...", "children": [], "refs": [], "post": "" } } }
```

共享投影代码：`shared/yjs-model.js`（Node 与浏览器 bundle 共用）。

## 3. 同步协议（复用现有 `/ws`）

保持 presence 的 JSON 消息不变，新增：

```text
客户端 -> 服务端
{ type: "yjs-sync", update: "<base64 full update>", seq }
{ type: "yjs-update", update: "<base64 delta>", seq }

服务端 -> 客户端
{ type: "yjs-state", update: "<base64 full update>", revision }
{ type: "yjs-update", update: "<base64 delta>", connId }
{ type: "yjs-ack", seq }
```

流程：

1. 客户端加载本地 localStorage 的 Yjs 状态；首次则用 `/api/documents/:docId/content` 的 JSON 初始化。
2. WS 握手校验 Cookie；`join` 带 `docId`，服务端校验成员后发送 `welcome`。
3. 客户端发送 `yjs-sync`（本地完整状态）。
4. 服务端把更新合并到该文档的 `Y.Doc`，计算增量并广播给该文档其他客户端，然后回发完整 `yjs-state`。
5. 本地编辑：客户端把 `state.doc` 的字段差异写入 Y.Doc，产生 `yjs-update`。
6. 服务端 120ms debounce 将 Y.Doc 投影 JSON 写入 `documents`，并广播 `doc`（CRDT 客户端只更新 revision，不重载文档）。
7. 版本提交读取该文档当前 `Y.Doc` 投影，保证快照是最新合并结果。

> 服务端不把 Yjs 二进制存入 `versions`；历史版本仍是 JSON。

## 4. 客户端细节

- `spike/vendor/crdt.js`：由 `editor/crdt-entry.js` 用 esbuild 打包，暴露 `window.MyCRDT`。
- `initCRDT(serverDoc)`：加载 localStorage → 必要时用服务端 JSON 初始化 → 创建 `Y.UndoManager`。
- `syncDocToY()`：把普通文档投影的字段差异写入 Y.Doc：
  - `text`/`post` 用公共前后缀计算删除/插入，保留并发文本合并能力
  - `children`/`refs` 用 LCS 计算保留项，减少并发排序冲突
- 远端更新：`onYDocUpdate` 重新投影 `state.doc`、`recompute()`、刷新撤销按钮。
- 本地更新：不重投影，直接发送增量。
- 只读预览期间：远端更新仍合并进 Y.Doc，但不覆盖预览 `state.doc`，只标记“工作区已更新”；退出预览时从 Y.Doc 投影回当前文档。
- 离线：每个 Yjs update 写入 `localStorage['nouscanvas.yjs.<docId>']`；重连发送完整状态。
- 撤销：`Y.UndoManager` 的 `trackedOrigins = new Set(['local'])`；远端更新不进入本地撤销栈。

## 5. 服务端细节

`server/src/server.js`：

- 服务端 Y.Doc **懒加载**：首次 `yjs-sync` 若本地为空，从 `documents.content` hydrate；非空客户端状态由服务端合并，避免双方重复 hydrate 产生 Map key 冲突。
- `applyClientYUpdate(docId, ...)`：合并 → 计算增量 → 只广播给该文档 room → 120ms 后持久化。
- `GET /api/documents/:docId/content` 返回该文档 Y.Doc 投影（未初始化时读 DB）；`PUT .../content` 写 DB 后同步 Y.Doc。
- 旧 `/api/document` / `PUT` 仍保留：要求登录且能访问 `shared`，写 DB 后同步 `shared` 的 Y.Doc。
- 版本提交：`readCurrentDocument(docId)` 从该文档 Y.Doc 投影，确保包含尚未 debounce 落库的更新；未加载 Y.Doc 时读 DB。
- 兼容性：旧的 P2 客户端仍可通过 `PUT` 写整篇文档；新客户端不再使用 `PUT`。

## 6. 测试

构建浏览器 bundle：

```bash
cd editor
npm run build:crdt
```

CRDT/WS 集成测试（需要临时服务，避免真实数据）：

```bash
cd server
PORT=8893 NOUSCANVAS_DATA_DIR=/tmp/nouscanvas-crdt npm start
# 另一个终端
NOUSCANVAS_BASE=http://127.0.0.1:8893 npm run test:crdt
```

覆盖：

- 客户端 A 同步初始文档
- 客户端 B 接收完整状态
- B 修改 A 的文本 + 新增 C，A 收到并收敛
- A/B 基于同一状态并发修改 → 服务端与两端最终一致
- 版本提交快照包含合并结果

浏览器已手工验证：初始化、增删改、Y.UndoManager、刷新缓存、版本预览、Diff、版本提交。

## 7. 风险与后续

| 风险 | 现状/后续 |
|---|---|
| 帖子编辑器并发 | Milkdown 尚未直接绑定 `Y.Text`；远端更新时可能需要重开帖子 |
| localStorage 容量 | 大文档/多文档后换 `y-indexeddb` |
| JSON/base64 WS 开销 | 量大后换二进制协议或 `y-websocket` server utils |
| 服务端 120ms debounce | 崩溃可能丢最后短窗口更新；已做备份/恢复演练 |
| 旧 `PUT` 覆盖 | 新客户端不再使用；P4 加鉴权后下线旧入口 |
| 单文档 | P4 已支持每文档独立 Y.Doc + 路由 + 成员权限 |
| 按人撤销 | 本地 UndoManager；跨设备/账号级撤销需 P4 |
