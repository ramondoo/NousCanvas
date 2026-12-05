# 版本管理设计（Versioning）

> 状态：**设计稿（未实现）**
> 目标：类似 Git 的「提交 / 历史 / 只读回看 / 恢复 / Diff」，但不引入分支与复杂合并。
> 与实时协作（B2/B3）解耦：**同步层负责实时，版本层负责历史**。

## 0. 已确认的长期决策
- 长期形态：**多文档 + 账号 + 分享**
- 分支 / 合并：**不做**（复杂且使用率低）；用「选择性恢复 / 摘取」替代
- 工程化：**功能稳定后**再迁移 React + TS + pnpm
- **自动快照：不做**；只保留手动「保存版本」；危险操作前仅**提示**用户先保存
- 因此：版本管理从第一天就按 **文档维度** 设计（`document_id`）；当前单文档用 `document_id='shared'`，多文档上线后无需改表结构。

## 1. 背景与目标

当前系统：单文档（`documents` 表）、自动保存、revision 自增、WebSocket 广播、last-write-wins。
需要补齐：

- 当前内容 = **Working tree**（持续自动保存，不等于提交）
- 显式 **Commit**：不可变快照 + 说明 + 作者 + 时间
- **只读预览**旧版本（不切走工作区）
- **恢复**旧版本（写入工作区并生成新提交，非破坏）
- **Diff**：结构化节点级差异 + 帖子 Markdown 文本差异
- 为将来「分支/合并」预留概念，但 **V1/V2 不实现 merge**

## 2. 范围

### 做
- 版本提交、列表、详情、只读预览、恢复
- 结构 Diff + 帖子文本 Diff
- 版本面板 UI、预览横幅、对比视图
- 快照压缩、保留策略、备份建议
- 与现有 WebSocket 广播协作（提交/恢复后刷新）

### 不做（明确不做）
- 分支（branch）、HEAD 切换、三方合并（3-way merge）——**已确认不做**（复杂且使用率低）
- **自动快照**（定时/危险操作自动建版本）——**已确认不做**；改为危险操作前提示
- 版本级权限（等账号/分享阶段）
- CRDT 内部历史的直接呈现（等 B3）
- 自动合并冲突 UI

## 3. 概念模型

| 概念 | 说明 |
|---|---|
| Working tree | `documents` 当前文档（自动保存，可能领先于最新版本） |
| Commit / Version | `versions` 表中一条不可变快照（按 `seq` 线性递增） |
| HEAD | 最新版本 = `seq` 最大者；工作区可包含未提交改动 |
| Preview | 拉取旧版本快照，前端进入**只读模式** |
| Restore | 旧快照写回 `documents`，并自动生成“恢复至 vX”新版本 |
| Diff | 两个快照（或当前工作区 vs 快照）的语义差异 |
| Merge | **本阶段不做**；V3 用「选择性恢复/摘取」替代 |

> 关键取舍：多人实时协作下，**不提供“切走工作区”**（避免他人编辑混乱），只提供只读预览 + 恢复为新版本。

## 4. 数据模型

### 4.1 工作区（现有）
`documents(id='shared', schema_version, content JSON, revision, updated_at)` 保持不变。
`revision` 每次自动保存 +1，用于协作广播。

### 4.2 版本表（新增）

```sql
CREATE TABLE versions (
  id            TEXT PRIMARY KEY,   -- v_<seq>_<hash8>
  document_id   TEXT NOT NULL,      -- 所属文档（当前 'shared'）
  seq           INTEGER NOT NULL,   -- 每文档内 1,2,3…
  parent_id     TEXT,               -- 同文档上一条；首条为 NULL
  hash          TEXT,               -- 快照内容哈希（sha256 前 8/16 位）
  message       TEXT NOT NULL,
  author_id     TEXT,               -- 当前匿名 clientId；账号后为用户 id
  author_name   TEXT,
  created_at    INTEGER NOT NULL,   -- 毫秒
  revision      INTEGER NOT NULL,   -- 提交时工作区的 revision
  doc_json      BLOB NOT NULL,      -- gzip 压缩后的完整文档 JSON
  stats_json    TEXT                -- {nodes, posts, added, removed,...}
);
CREATE UNIQUE INDEX uq_versions_doc_seq ON versions(document_id, seq);
CREATE INDEX idx_versions_seq ON versions(document_id, seq DESC);
```

### 4.3 说明
- **按文档维度**：`seq` 在文档内自增；当前单文档 `document_id='shared'`；多文档上线后表结构不变。
- **全量快照 + gzip**：先保证正确性；2000 节点约几百 KB，压缩后更小。后续量级上来再考虑 delta。
- **线性历史**：`parent_id` 指向 `seq-1`；不存分支指针。
- **id**：`v_<seq>_<hash8>`，既有序又可读；`hash` 取规范化 JSON 的 sha256。
- **author**：来自 `X-Client-Id` / `X-Client-Name`（现有匿名身份）；B4 后替换为账号。
- **stats**：节点数、有帖子节点数、与父版本的 `+/-` 统计（提交时计算）。

## 5. 提交语义

- **Commit = 服务端抓当前工作区**做原子快照（不是客户端上传自己的内存文档）。
  - 原因：实时协作下工作区随时在变；服务端抓取可保证快照与 revision 一致、避免半提交。
- 提交时在同一事务内：
  1. 读取 `documents.content` / `revision`；
  2. 计算 `seq = max(seq)+1`、`hash`、`stats`；
  3. 写入 `versions`（gzip）；
  4. 广播 `version` 事件（不改变工作区，不触发 doc 刷新）。
- 作者：`X-Client-Id` + `X-Client-Name`（现有匿名身份）。
- 提交**不修改** `documents`，因此不影响正在编辑的人。
- 可选“我的视角提交”：后续再议（当前统一抓服务端状态）。

## 6. 接口契约

```
POST /api/documents/:docId/versions
  headers: X-Client-Id, X-Client-Name
  body: { message }
  200: { id, seq, hash, message, authorName, createdAt, revision, stats }
  400: message 为空 / 过长

GET /api/documents/:docId/versions?limit=50&before=<seq>
  200: { versions: [ {id,seq,parentId,hash,message,authorName,createdAt,revision,stats} ] }  // 不含快照体

GET /api/documents/:docId/versions/:id
  200: { id, seq, message, authorName, createdAt, revision, stats, doc: Document }
  404

POST /api/documents/:docId/versions/:id/restore
  headers: X-Client-Id, X-Client-Name
  200: { ok, restoredFrom, newVersion: {id,seq,...}, revision }
  404, 409（可选：并发恢复提示）

GET /api/documents/:docId/versions/:id/export?format=json|md   （可选，后续）
```

> 当前单文档阶段可保留兼容别名 `/api/versions*`（内部固定 `docId='shared'`）；多文档上线后只保留文档维度路由。

- 列表分页按 `seq DESC`；最近 50 条。
- `restore`：读取旧 `doc` → 写入工作区（revision+1）→ 以“恢复至 vX”生成新版本 → 广播 `doc` + `version`。
- 失败返回统一 `{ error }`。

## 7. 快照与保留策略

- 压缩：`zlib.gzipSync(JSON.stringify(doc))`，读取时 `gunzipSync`。
- **仅手动提交**：用户点「保存版本」并填写说明；系统**不做定时/自动快照**。
- 保留：手动版本**永久保留**；V1 不提供删除（后续可按管理员策略扩展）。
- **危险操作前提示**：生成样例覆盖、导入覆盖、批量删除超过阈值等，弹窗提示“建议先保存版本”；由用户决定，**不自动创建**。
- 版本不是数据库备份：仍需 SQLite 定期备份 + 导出。
- 规模：单条快照几百 KB 量级；1000 条版本约数百 MB，需监控；必要时改 delta。

## 8. Diff 设计

### 8.1 结构 Diff（节点级）
输入：`baseDoc`、`targetDoc`（任意两个快照，或“当前工作区 vs 快照”）。
按 `nodeId` 取并集比较：

| 变更类型 | 判定 |
|---|---|
| `node_added` | base 无、target 有 |
| `node_removed` | base 有、target 无 |
| `node_text` | `text` 不同 |
| `node_post` | `post` 不同（含空→非空） |
| `node_moved` | `parentId` 不同 |
| `node_reordered` | 同一父节点下 `children` 顺序变化 |
| `refs_changed` | `refs` 集合变化（新增/删除） |

- 排序变化：对每个父节点的 children 做 LCS，输出插入/删除/移动摘要（简化：只报告“顺序变化”列表）。
- `collapsed` 可忽略（视图状态）。

### 8.2 帖子文本 Diff
- 对 `post` 做**行级** diff（LCS），输出 `equal/insert/delete` 段。
- UI：左右对照或内联高亮；长文可折叠未变更段。

### 8.3 输出与 UI
- 默认“当前工作区 vs 选中版本”；支持“版本 A vs 版本 B”。
- 变更列表可点击 → 定位画布节点（切换选中/聚焦）。
- 顶部统计：`+新增 / -删除 / ~修改 / 移动`。
- Diff 可在前端计算（拉两份快照），避免服务端压力；后续可加 `/api/versions/diff`。

## 9. 只读预览（Preview）

流程：
1. `GET /api/versions/:id` 取 `doc`；
2. 前端进入 `previewMode = { versionId }`：
   - `state.doc = snapshot`、`recompute()`；
   - 禁用：编辑命令、拖拽、加/删/改、帖子保存、自动保存；
   - 顶部/底部显示横幅：`正在预览 v_12（只读） · 返回当前 / 恢复此版本`；
3. 退出预览：重新 `GET /api/document` 载入工作区；
4. 预览期间收到他人 `doc` 广播：**不覆盖预览**，只提示“工作区已更新”。

## 10. 恢复（Restore）

流程：
1. `POST /api/versions/:id/restore`；
2. 服务端：旧快照写入 `documents`（revision+1），并生成新版本 `message="恢复至 vX"`，parent=当前最新；
3. 广播 `doc`（所有人刷新工作区）+ `version`（历史面板刷新）；
4. 前端退出预览，载入新工作区并提示“已恢复为 vX”。

并发：两人同时恢复 → 服务端串行，后提交者覆盖；可在响应中提示“期间工作区已变化”。

## 11. Merge 决策（重要）

**V1/V2 不做三方合并。** 原因：
- 树形结构：移动/改父子、同级排序、refs 防环、帖子 diff3；
- 冲突 UI 成本高；
- 与实时协作定位重叠（Yjs 后日常协作无需手动 merge）。

替代方案：
- **V3 选择性恢复 / 摘取**：
  - 从旧版本恢复**某节点的帖子**到当前节点；
  - 从旧版本**摘取某棵子树**（深拷贝 + 新 UUID）挂到当前选中节点（类似粘贴）；
  - 不覆盖其他改动，风险低、覆盖大多数“拿回旧内容”的需求。
- **分支/合并：已确认不做**（复杂、使用率低）。需要并行草稿时，用“复制为新文档 / 导出再导入”替代；多文档上线后天然支持。

## 12. 与实时协作（B2/B3）的关系

- **B2（现状）**：
  - 工作区通过 `PUT /api/document` 自动保存并广播 `doc`；
  - 新增 `version` 广播（只通知历史变化，不触发工作区刷新）；
  - 提交不改工作区；恢复会改工作区并广播 `doc`。
- **B3（Yjs）**：
  - 同步层换成 Yjs 后，**版本层仍然存“可移植文档 JSON”**（从 Y.Doc 投影）；
  - 版本库不存 Yjs 二进制，保证 Diff/恢复与 CRDT 解耦；
  - 预览只影响本人，不影响协作；
  - 若未来做分支，可基于 Yjs update 合并，不必自研三方合并。
- 一句话：**同步层可替换，版本层接口稳定。**

## 13. 安全与权限

- 作者：当前匿名（`X-Client-Id` / `X-Client-Name`）；B4 账号后改为用户 id，并回填历史作者展示。
- 权限（B4）：
  - 谁可提交（所有编辑者 / 仅管理员）
  - 谁可恢复（建议：所有编辑者，但需二次确认）
  - 谁可删除版本（仅管理员；V1 不提供删除）
- 帖子内容：Milkdown 渲染 Markdown；导出/预览时对原始 HTML 做消毒，防 XSS。
- 提交/恢复接口加限流（例如每分钟 10 次）。
- 版本快照是用户数据：备份、导出、删除需谨慎；数据库备份与版本库分开。
- 生产环境移除 `server/.npmrc` 的 `strict-ssl=false`。

## 14. 前端设计

### 14.1 状态
```js
state.versions = [];          // 列表（不含快照体）
state.versionsOpen = false;   // 面板
state.previewVersion = null;  // { id, seq, doc } 只读预览
state.diff = null;            // { base, target, changes, postDiffs }
state.readOnly = false;       // 预览时为 true
```

### 14.2 UI
- 工具栏新增「**版本**」按钮 → 右侧/弹出面板「版本历史」。
- 面板顶部：「保存版本」按钮（弹输入框填说明）。
- 列表项：`v12 · 说明 · 作者 · 时间 · +3/-1`，悬停操作：**预览 / 对比 / 恢复**。
- 预览模式：顶部横幅 `正在预览 v12（只读）｜返回当前｜恢复此版本`。
- 对比视图：
  - 顶部选择：`当前工作区` / 版本 A / 版本 B；
  - 左：结构变更列表（点击定位画布）；右：帖子文本 diff；
  - 统计：新增/删除/修改/移动。

### 14.3 只读保护（必须）
- 所有编辑入口（加/删/改/拖拽/粘贴/帖子保存/撤销）在 `state.readOnly` 时禁用或 no-op。
- 自动保存：预览时**不触发**；退出预览重新载入工作区。
- 预览期间收到 `doc` 广播：不覆盖预览，仅提示“工作区已更新”。
- 退出预览：`GET /api/document` 重新载入并恢复可编辑。

## 15. 后端设计

### 15.1 模块
```
server/src/versions/
  store.js     // gzip、hash、stats、list/get/create/restore
  routes.js    // /api/versions*
```
- 复用现有 `node:sqlite` 连接；`documents` 读取/写入沿用现有逻辑。
- 提交/恢复用事务：`BEGIN IMMEDIATE` → 读取/写入 → `COMMIT`，异常 `ROLLBACK`。
- `seq`：`SELECT MAX(seq)` +1（单进程串行）；`UNIQUE` 约束兜底。
- `hash`：对规范化 JSON（键排序）做 sha256，取前 8/16 位。
- `stats`：`{ nodes, posts, added, removed, changed }`（相对父版本）。
- 广播：
  - 提交：`{ type:'version', seq, id, message, authorName, createdAt }`
  - 恢复：先 `doc` 广播（工作区变化），再 `version` 广播。

### 15.2 错误
- `400`：message 为空/超长、非法 id
- `404`：版本不存在
- `409`：可选（恢复时工作区 revision 已变化，提示确认）
- `500`：统一 `{ error }` + 日志

### 15.3 备份
- 版本库 + 工作区同在一个 SQLite 文件：定期 `VACUUM INTO` 或文件复制。
- 可选：每日导出最新版本 JSON/Markdown 到备份目录。

## 16. 里程碑与验收

### V1 · 提交 / 历史 / 只读预览 / 恢复
任务：
- [ ] `versions` 表与迁移（`node:sqlite`）
- [ ] version store：gzip、hash、seq、stats、list/get/create/restore
- [ ] REST：`POST /api/versions`、`GET /api/versions`、`GET /api/versions/:id`、`POST /api/versions/:id/restore`
- [ ] WS 广播 `version` 事件；恢复时广播 `doc`
- [ ] 前端：工具栏「版本」、历史面板、提交弹框、预览横幅、恢复确认
- [ ] 危险操作前提示「建议先保存版本」（不自动创建）
- [ ] `state.readOnly` 全链路保护（命令/拖拽/粘贴/帖子保存/自动保存）
- [ ] 文档与 API 说明

验收：
1. 点击保存版本 → 列表出现 `v1`，刷新后仍在；
2. 预览旧版本 → 画布/帖子显示旧内容，**无法编辑**，自动保存不触发；
3. 退出预览 → 回到最新工作区；
4. 恢复 → 工作区变为旧内容，生成 `恢复至 vX` 新版本，其他在线用户自动刷新；
5. 服务重启后版本与工作区都还在。

### V2 · Diff
任务：
- [ ] 结构 diff（added/removed/text/post/moved/reordered/refs）
- [ ] 帖子行级 diff（LCS）
- [ ] 对比 UI：当前 vs 版本、版本 vs 版本；统计与定位
- [ ] 单测 fixtures（改名/移动/删除/排序/帖子）
验收：
1. 构造 5 类变更，Diff 全部识别且统计正确；
2. 点击变更项能定位画布节点；
3. 两版本对比与“当前 vs 版本”结果一致。

### V3 · 选择性恢复（Merge-lite）
任务：
- [ ] 从版本恢复单节点帖子
- [ ] 从版本摘取子树（深拷贝 + 新 UUID）挂到当前节点
- [ ] 操作进入历史与撤销
验收：可把旧版本的帖子/子树拿回当前，且不覆盖其他改动。

### 后续独立阶段 · 多文档 + 账号 + 分享（不属于版本管理）
- 文档列表/归属/成员权限/分享链接；版本按文档维度天然生效；
- 作者由匿名 clientId 迁移为账号 id。

### 前置 P0（建议先做）
- 备份、上传校验、错误处理、E2E 冒烟、生产移除 strict-ssl 例外。

## 17. 测试计划

- 单元（纯函数）：
  - gzip 往返、hash 稳定性、seq/parent 计算、stats 计算；
  - 结构 diff 各变更类型 + 边界（根节点、引用、空 post）；
  - 帖子 LCS diff（插入/删除/替换）。
- 集成（Node）：
  - 提交→列表→详情→恢复 的 API 流程；
  - 提交与自动保存并发（事务/seq 唯一）；
  - 恢复后 revision 增加、广播触发；
  - 重启后读取一致。
- E2E（Playwright，后续）：
  - UI 提交/预览/退出/恢复/对比；
  - 只读保护（快捷命令无效、自动保存不触发）。
- Fixtures：base、rename、move、delete-subtree、reorder、post-edit、ref-add。
- 性能：2000 节点快照提交耗时、列表查询、gzip 大小。

## 18. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 快照体积膨胀 | gzip、保留策略、监控；后续 delta |
| 提交/恢复并发 | 事务 + seq 唯一；恢复提示工作区已变化 |
| 预览与自动保存冲突 | `readOnly` 全链路保护；预览不写库 |
| 版本误删/误恢复 | V1 不提供删除；恢复二次确认；快照不可变 |
| 帖子 XSS | 渲染/导出前消毒；限制外链 |
| Yjs 迁移影响版本层 | 版本层只存 JSON，接口不变 |
| UI 概念复杂（自动保存 vs 提交） | 文案区分“自动保存/保存版本”；提交说明必填 |

## 19. 决策与未决问题

### 已确认
- 长期形态：**多文档 + 账号 + 分享**
- 分支 / 合并：**不做**
- **自动快照：不做**（仅手动保存版本；危险操作前提示）
- 工程化：**功能稳定后**再做

### 仍需确认
1. 版本保留策略：手动永久，是否需要上限/删除？（账号阶段再定）
2. 恢复权限：所有编辑者 vs 仅管理员？（账号阶段定）
3. 提交抓“服务端当前状态”还是“我的视角”？
4. 版本是否需要导出/删除？
5. 账号上线后，历史匿名作者如何展示/归属？

## 附录

### A. SQL（完整）
```sql
CREATE TABLE IF NOT EXISTS versions (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_id TEXT,
  hash TEXT NOT NULL,
  message TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  created_at INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  doc_json BLOB NOT NULL,
  stats_json TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_versions_doc_seq ON versions(document_id, seq);
CREATE INDEX IF NOT EXISTS idx_versions_seq ON versions(document_id, seq DESC);
```

### B. API 示例
```bash
# 提交
curl -X POST http://localhost:8787/api/versions \
  -H 'Content-Type: application/json' \
  -H 'X-Client-Id: alice' -H 'X-Client-Name: 访客-alice' \
  -d '{"message":"完成第一版结构"}'

# 列表
curl 'http://localhost:8787/api/versions?limit=20'

# 详情（含快照）
curl http://localhost:8787/api/versions/v_1_ab12cd34

# 恢复
curl -X POST http://localhost:8787/api/versions/v_1_ab12cd34/restore \
  -H 'X-Client-Id: alice' -H 'X-Client-Name: 访客-alice'
```

### C. Diff 变更结构（建议）
```json
{
  "node_added":   [{ "id": "...", "text": "..." }],
  "node_removed": [{ "id": "...", "text": "..." }],
  "node_text":    [{ "id": "...", "from": "旧", "to": "新" }],
  "node_post":    [{ "id": "...", "fromLen": 0, "toLen": 120 }],
  "node_moved":   [{ "id": "...", "fromParent": "...", "toParent": "..." }],
  "node_reordered":[{ "parentId": "...", "from": ["a","b"], "to": ["b","a"] }],
  "refs_added":   [{ "hostId": "...", "targetId": "..." }],
  "refs_removed": [{ "hostId": "...", "targetId": "..." }],
  "postDiffs":    [{ "nodeId": "...", "ops": [{"type":"equal|insert|delete","text":"..."}] }]
}
```

### D. UI 线框（文字）
```
[工具栏] 搜索定位 | 加引用 | 聚焦 | 适配 | 版本
┌ 版本历史 ───────────────────────────────┐
│ [保存版本]                               │
│ v12  完成第一版结构   访客-alice  10:24  │
│      +3 / -1      [预览] [对比] [恢复]   │
│ v11  ...                                 │
└──────────────────────────────────────────┘

预览横幅：正在预览 v12（只读）｜返回当前｜恢复此版本
对比视图：变更统计 + 结构变更列表 + 帖子文本 diff
```



