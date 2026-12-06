# 版本管理设计（只读历史）

> 状态：**P1 · V1 已实现**（只读历史；无恢复/回滚、无导出）；**P2 Diff 已实现**
> 实现：`server/src/server.js`（表/接口/WS）、`spike/core.js`（结构/帖子 diff）、`spike/app.js`（面板/预览/对比）、`spike/index.html`（UI）
> 冒烟：`cd server && npm run test:versions`；核心自测：`spike/run-tests.sh`
> 定位：类似 Git 的「提交 / 历史 / 只读回看 / Diff」；**不提供恢复/回滚**，不引入分支与合并。
> 与实时协作（B2/B3）解耦：同步层负责实时，版本层负责历史。

## 0. 已确认决策
- 长期形态：**多文档 + 账号 + 分享**
- **恢复 / 回滚：不支持**；历史版本**仅用于查看 / 对比**
- 分支 / 合并：**不做**
- 自动快照：**不做**；仅手动「保存版本」；危险操作前只提示
- **版本导出：暂不做**（历史仅在线查看/对比）
- **提交快照：服务端当前状态**（已确认）
- 账号：上线后**不存在匿名账号**（必须登录）；历史匿名作者的归属需迁移/标注
- 工程化：功能稳定后再迁移 React + TS + pnpm
- 版本管理从第一天按**文档维度**设计（`document_id`）；当前单文档用 `'shared'`

## 1. 背景与目标

当前系统：单文档、自动保存、revision 自增、WebSocket 广播、last-write-wins。
自动保存只维护**一份可变的最新状态**，没有历史；版本管理提供：

- **Commit（保存版本）**：不可变快照 + 说明 + 作者 + 时间
- **历史列表 / 只读预览**：查看任意历史版本
- **Diff**：结构化节点差异 + 帖子 Markdown 文本差异
- **审计**：谁在何时提交了什么

> 明确不提供“把旧版本写回工作区”的能力（不恢复、不回滚）。

## 2. 范围

### 做
- 版本提交、列表、详情、只读预览
- 结构 Diff + 帖子文本 Diff
- 版本面板 UI、预览横幅、对比视图
- 快照压缩、保留策略、备份建议
- 与现有 WebSocket 协作（提交后刷新历史）

### 不做（明确不做）
- **恢复 / 回滚**（整版恢复、选择性恢复/摘取）
- 分支（branch）、三方合并（3-way merge）
- 自动快照（定时/危险操作自动建版本）
- 版本级权限（等账号/分享阶段）
- CRDT 内部历史的直接呈现（等 B3）

## 3. 概念模型

| 概念 | 说明 |
|---|---|
| Working tree | `documents` 当前文档（自动保存，可能领先于最新版本） |
| Commit / Version | `versions` 表中一条不可变快照（按 `document_id` 内 `seq` 递增） |
| HEAD | 最新版本 = 该文档 `seq` 最大者；工作区可包含未提交改动 |
| Preview | 拉取旧版本快照，前端进入**只读模式**查看 |
| Diff | 两个快照（或当前工作区 vs 快照）的语义差异 |
| Restore | **不提供** |
| Merge | **不提供** |

> 关键取舍：多人实时协作下，历史只读，避免“切走工作区/误回滚”带来的混乱。

## 4. 数据模型

`documents` 保持不变（当前单文档 `id='shared'`；多文档后每行一个文档）。
新增版本表（按文档维度）：

```sql
CREATE TABLE versions (
  id            TEXT PRIMARY KEY,   -- v_<seq>_<hash8>
  document_id   TEXT NOT NULL,      -- 所属文档（当前 'shared'）
  seq           INTEGER NOT NULL,   -- 每文档内 1,2,3…
  parent_id     TEXT,               -- 同文档上一条；首条为 NULL
  hash          TEXT,               -- 快照内容哈希（sha256 前 8/16 位）
  message       TEXT NOT NULL,
  author_id     TEXT,               -- 账号 id（上线后）；历史匿名记录标注
  author_name   TEXT,
  created_at    INTEGER NOT NULL,   -- 毫秒
  revision      INTEGER NOT NULL,   -- 提交时工作区的 revision
  doc_json      BLOB NOT NULL,      -- gzip 压缩后的完整文档 JSON
  stats_json    TEXT                -- {nodes, posts, added, removed,...}
);
CREATE UNIQUE INDEX uq_versions_doc_seq ON versions(document_id, seq);
CREATE INDEX idx_versions_seq ON versions(document_id, seq DESC);
```

说明：
- **seq 每文档独立自增**；线性历史（无分支）。
- **全量快照 + gzip**；后续量级上来再考虑 delta。
- **author**：账号上线后为真实用户；上线前的历史版本 author 显示为“访客/未知”，迁移策略待定。

## 5. 提交语义

- **Commit = 服务端抓当前工作区**做原子快照（已确认）。
- 同一事务内：
  1. 读取 `documents.content` / `revision`；
  2. 计算 `seq = max(seq)+1`（该文档）、`hash`、`stats`；
  3. 写入 `versions`（gzip）；
  4. 广播 `version` 事件。
- 提交**不修改** `documents`，不影响正在编辑的人。
- 作者：账号登录后的用户（上线前记录 clientId 并标注为匿名历史）。

## 6. 接口契约

```
POST /api/documents/:docId/versions
  headers: 账号鉴权（上线后）；当前可用 X-Client-Id
  body: { message, authorName? }
  200: { id, seq, parentId, hash, message, authorId, authorName, createdAt, revision, stats }
  400: message 为空 / 过长
  404: 文档不存在

GET /api/documents/:docId/versions?limit=50&before=<seq>
  200: { versions: [ {id,seq,parentId,hash,message,authorId,authorName,createdAt,revision,stats} ] }

GET /api/documents/:docId/versions/:id
  200: { id, seq, message, authorName, createdAt, revision, stats, doc: Document }
  404
```

> P4 起前端使用 `?doc=<docId>`；版本接口要求登录且是文档成员（owner/editor），未受邀返回 403。
> **没有 restore 接口。**

## 7. 快照与保留策略

- 压缩：`zlib.gzipSync(JSON.stringify(doc))`，读取时 `gunzipSync`。
- **仅手动提交**：用户点「保存版本」并填写说明；系统**不做定时/自动快照**。
- 保留：手动版本**永久保留**；V1 不提供删除（后续可按管理员策略扩展）。
- **危险操作前提示**：生成样例覆盖、导入覆盖、批量删除超过阈值等，弹窗提示“建议先保存版本”；由用户决定，**不自动创建**。
- 版本不是数据库备份：仍需 SQLite 定期备份。
- 规模：单条快照几百 KB 量级；1000 条版本约数百 MB，需监控；必要时改 delta。

## 8. Diff 设计

### 8.1 结构 Diff（节点级）（✅ 已实现于 `spike/core.js`）
输入：`baseDoc`、`targetDoc`（任意两个快照，或“当前工作区 vs 快照”）。按 `nodeId` 取并集比较：

| 变更类型 | 判定 |
|---|---|
| `node_added` | base 无、target 有 |
| `node_removed` | base 有、target 无 |
| `node_text` | `text` 不同 |
| `node_post` | `post` 不同（含空→非空） |
| `node_moved` | `parentId` 不同 |
| `node_reordered` | 同一父节点下 `children` 顺序变化 |
| `refs_changed` | `refs` 集合变化 |

- 排序变化：对每个父节点的 children 做 LCS，输出插入/删除/移动摘要。
- `collapsed` 忽略（视图状态）。
- 实现：一个节点只产出一条 entry，`kinds` 可同时包含 text/post/moved/reordered/refs；added/removed 节点 side 指向存在的快照。
- 统计：`added/removed/text/post/moved/reordered/refs + total`；`changed` 不重复计数同一节点的多个类型。

### 8.2 帖子文本 Diff（✅ 已实现）
- 对 `post` 做**行级** diff（LCS），输出 `equal/insert/delete` 段，带 base/target 行号。
- 先剥离公共前缀/后缀；极端长文（中间块 > 400k 单元）退化为整块替换，避免卡死。
- UI：逐行高亮，新增绿色 +，删除红色 -，等宽字体。

### 8.3 输出与 UI（✅ P2）
- 默认“选中版本 → 当前工作区”（历史在前、当前在后，新增/删除方向符合直觉）；两个下拉都可选“当前工作区”或任意版本，支持“版本 A vs 版本 B”。
- 变更列表可点击 → 右侧详情 + 帖子行级 diff；详情“定位到画布”。
- 顶部统计：`+新增 / -删除 / ~文本 / ▤帖子 / ↕移动 / ↔排序 / ↗引用`。
- Diff 前端计算（拉两份快照）；版本快照缓存；无服务端 diff 接口。

## 9. 只读预览（Preview）

流程：
1. `GET /api/documents/:docId/versions/:id` 取 `doc`；
2. 前端进入 `previewMode = { versionId }`：
   - `state.doc = snapshot`、`recompute()`；
   - 禁用：编辑命令、拖拽、加/删/改、帖子保存、自动保存；
   - 横幅：`正在预览 v12（只读） · 返回当前`（**没有“恢复”按钮**）；
3. 退出预览：重新 `GET /api/document` 载入工作区；
4. 预览期间收到他人 `doc` 广播：**不覆盖预览**，只提示“工作区已更新”。

### 只读保护（必须）
- 所有编辑入口（加/删/改/拖拽/粘贴/帖子保存/撤销）在 `state.readOnly` 时禁用或 no-op。
- 自动保存：预览时**不触发**。
- 退出预览后恢复可编辑。

## 10. 恢复 / 回滚（明确不做）

- 不提供将旧版本写回工作区的任何操作（整版恢复、选择性恢复/摘取都不做）。
- 历史版本的用途是：**查看、对比、审计**。
- 如果用户想取回旧内容：只能在预览中**手动复制文本**；系统不会自动回滚。
- 理由：
  - 多人实时协作下，回滚会突然改变所有人看到的内容，风险高；
  - 去掉恢复后，版本层只读，逻辑与权限都更简单。

## 11. 分支 / 合并（明确不做）

- 不提供分支、HEAD 切换、三方合并、冲突 UI。
- 需要并行草稿时：用「复制为新文档」替代（多文档上线后天然支持）。
- 历史保持线性（`parent_id` 指向同文档上一条）。

## 12. 与实时协作（B2/B3）的关系

- **B2（现状）**：
  - 工作区通过 `PUT /api/document` 自动保存并广播 `doc`；
  - 版本提交**不改工作区**，只广播 `version` 事件（刷新历史面板）。
- **B3（Yjs）**：
  - 同步层换成 Yjs 后，**版本层仍存“可移植文档 JSON”**（从 Y.Doc 投影）；
  - 版本库不存 Yjs 二进制，保证 Diff/预览与 CRDT 解耦；
  - 预览只影响本人，不影响协作。

## 13. 账号与作者

- **账号上线后不再有匿名账号**：所有用户必须登录；版本提交要求登录。
- `author_id` / `author_name` 记录真实用户；账号上线前的历史版本作者为匿名 clientId，界面显示为“访客/未知”，归属迁移方案待定。
- 版本列表按作者展示（头像/名称，账号阶段）。

## 14. 安全与权限

- **提交**：账号上线后要求登录；未登录不可提交。
- **查看/预览**：需对该文档有访问权限（多文档/分享阶段）。
- **恢复/回滚**：不提供，因此没有“恢复权限”问题。
- 版本删除：V1 不提供；后续如需，仅管理员。
- 帖子内容：渲染/导出时对 HTML 消毒，防 XSS。
- 提交接口限流（例如每分钟 10 次）。
- 版本快照是用户数据：备份、删除需谨慎；数据库备份与版本库分开。
- `server/.npmrc` 已删除：仓库里不再关闭 npm 的 TLS 校验（本机证书问题请用 `NODE_EXTRA_CA_CERTS` / `npm config set cafile` 解决）。

## 15. 前端设计

### 15.1 状态
```js
state.versions = [];          // 列表（不含快照体）
state.versionsOpen = false;   // 面板
state.previewVersion = null;  // { id, seq, message, createdAt } 只读预览
state.diff = null;            // { base, target, changes, postDiffs }
state.readOnly = false;       // 预览时为 true
```

### 15.2 UI
- 工具栏「**版本**」按钮 → 版本历史面板。
- 面板顶部：说明输入框 + 「保存版本」。
- 列表项：`v12 · 说明 · 作者 · 时间 · +3/-1`，操作：**预览 / 对比**（**没有恢复**）。
- 预览模式：横幅 `只读预览 v12 · 说明｜返回当前`。
- 对比：全屏弹层，默认“选中版本 → 当前工作区”；两个下拉都可选当前或版本。
- 对比视图：选择“当前工作区 / 版本 A / 版本 B”，展示结构变更列表 + 帖子文本 diff + 统计。
- 变更项可点击定位画布节点。

### 15.3 只读保护（必须）
- 所有编辑入口（加/删/改/拖拽/粘贴/帖子保存/撤销）在 `state.readOnly` 时禁用或 no-op。
- 自动保存：预览时**不触发**；退出预览重新载入工作区。
- 预览期间收到 `doc` 广播：不覆盖预览，仅提示“工作区已更新”。

## 16. 后端设计

### 16.1 模块
```
server/src/server.js   // P1：versions 表 + 路由 + gzip/hash/stats + WS 广播
server/test/version-smoke.mjs
```
- 复用 `node:sqlite`；`documents` 读取沿用现有逻辑。
- 提交用事务：`BEGIN IMMEDIATE` → 读取/写入 → `COMMIT`，异常 `ROLLBACK`。
- `seq`：该文档 `MAX(seq)+1`（单进程串行）；唯一索引兜底。
- `hash`：规范化 JSON（键排序）sha256 前 12 位。
- `stats`：`{ nodes, posts, added, removed, changed }`（相对父版本）。
- 广播：`{ type:'version', docId, seq, id, message, authorName, createdAt, revision, stats }`。
- 测试数据隔离：`NOUSCANVAS_DATA_DIR` 可指定临时数据目录。

### 16.2 错误
- `400`：message 为空/超长、非法 id
- `401/403`：账号阶段未登录/无权限
- `404`：版本/文档不存在
- `500`：统一 `{ error }` + 日志

### 16.3 备份
- 版本库 + 工作区同一 SQLite：定期 `VACUUM INTO` 或文件复制。
- 可选（运维）：每日备份最新版本 JSON 到备份目录。

## 17. 里程碑

### V1 · 提交 / 历史 / 只读预览（✅ 已实现）
任务：
- [x] `versions` 表与迁移（doc 维度）
- [x] version store：gzip、hash、seq、stats、list/get/create
- [x] REST：`POST/GET /api/documents/:docId/versions`、`GET .../:id`
- [x] WS 广播 `version` 事件
- [x] 前端：工具栏「版本」、历史面板、提交说明、预览横幅
- [x] `state.readOnly` 全链路保护（命令/拖拽/粘贴/帖子保存/自动保存）
- [x] 危险操作前提示「建议先保存版本」（不自动创建）
- [x] 文档与 API 说明
- [x] 只读预览支持查看旧帖子；右键可复制节点文本
- [x] 冒烟：`server/test/version-smoke.mjs`（临时 DB，不影响真实数据）

实现备注：
- 工具栏按钮 → 右侧面板；说明输入框 + 「保存版本」；列表项「预览 / 对比（P2 占位）」。
- 提交前先 flush 本地待保存改动，再让服务端抓当前状态；提交不改变工作区。
- 预览期间屏蔽编辑命令/拖拽/粘贴/帖子/撤销，自动保存 no-op；收到 `doc` 广播只标“工作区已更新”。
- 帖子可只读查看（隐藏工具栏、`contenteditable=false`）；右键“查看帖子… / 复制节点文本”便于取回旧内容。
- 只读横幅「返回当前」重新拉取 `/api/document`。
- **无 restore/export 路由与按钮。**

验收：
1. 保存版本 → 列表出现 `v1`，刷新/重启后仍在；
2. 预览旧版本 → 画布/帖子显示旧内容，**无法编辑**，自动保存不触发；
3. 退出预览 → 回到最新工作区；
4. 提交不改变工作区，其他用户只看到历史列表更新；
5. **不存在恢复/回滚接口与按钮**。

### V2 · Diff（✅ 已实现）
任务：
- [x] 结构 diff（added/removed/text/post/moved/reordered/refs）
- [x] 帖子行级 diff（LCS）
- [x] 对比 UI：当前 vs 版本、版本 vs 版本；统计与定位
- [x] 单测 fixtures（核心自测 110 项）

实现备注：
- `MM.diffDocuments(base, target)`：按 nodeId 取并集；一个节点一条 entry，`kinds` 可多选。
- children 顺序用 LCS 检测；refs 用集合差；collapsed 忽略。
- `MM.diffPostLines`：公共前后缀 + LCS，带行号；极端长文退化。
- UI：全屏对比弹层；基准/目标下拉（均可选当前工作区）；默认历史版本 → 当前，左侧列表、右侧详情；帖子逐行高亮；定位到画布（目标版本会进只读预览后定位，当前则直接选中）。
- 快照在前端按需拉取并缓存；无服务端 diff 接口。

验收：5 类变更全部识别且统计正确；点击可定位画布。

### 后续阶段（不属于版本管理）
- **B3 CRDT**：实时协作、离线、按人撤销；版本仍存 JSON 快照。
- **多文档 + 账号 + 分享**：文档列表/归属/成员权限/分享；无匿名账号。
- **体验/导出**、**工程化（功能稳定后）**。

## 18. 测试计划

- 单元：gzip 往返、hash 稳定性、seq/parent、stats；结构 diff 各类型；帖子 LCS。
- 集成：提交→列表→详情；提交与自动保存并发（事务/seq 唯一）；重启后读取一致；**确认无 restore 路由**（`npm run test:versions`）。
- E2E：UI 提交/预览/退出/对比；只读保护（快捷命令无效、自动保存不触发）。
- Fixtures：base、rename、move、delete-subtree、reorder、post-edit、ref-add。
- 性能：2000 节点快照提交耗时、列表查询、gzip 大小。

## 19. 风险与缓解

| 风险 | 缓解 |
|---|---|
| **没有恢复/回滚**：误删/覆盖后无法找回 | 危险操作前提示先保存版本；SQLite 定期备份；用户可手动复制 |
| 快照体积膨胀 | gzip、监控；后续 delta |
| 提交并发 | 事务 + `(document_id,seq)` 唯一 |
| 预览与自动保存冲突 | `readOnly` 全链路保护；预览不写库 |
| 帖子 XSS | 渲染/导出前消毒 |
| 历史匿名作者 | 账号上线时迁移/标注“访客/未知” |
| 用户不提交导致无历史 | 提交入口显眼 + 危险操作提示；不强制自动快照 |

## 20. 决策与未决问题

### 已确认
- 长期形态：**多文档 + 账号 + 分享**
- **恢复/回滚：不支持**（历史只读）
- **分支/合并：不做**
- **自动快照：不做**（仅手动保存版本）
- **版本导出：暂不做**
- **提交快照：服务端当前状态**
- **账号：上线后不存在匿名账号**
- 工程化：功能稳定后

### 仍需确认
1. 版本保留策略：手动永久，是否需要上限/删除？（账号阶段再定）
2. 账号上线后，历史匿名作者如何展示/归属？

## 附录

### A. SQL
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

### B. API 示例（无 restore）
```bash
# 提交
curl -X POST http://localhost:8787/api/documents/shared/versions \
  -H 'Content-Type: application/json' \
  -d '{"message":"完成第一版结构"}'

# 列表
curl 'http://localhost:8787/api/documents/shared/versions?limit=20'

# 详情（含快照）
curl http://localhost:8787/api/documents/shared/versions/v_1_ab12cd34
```

### C. UI 线框（文字）
```
[工具栏] 搜索定位 | 加引用 | 聚焦 | 适配 | 版本
┌ 版本历史 ───────────────────────────────┐
│ [保存版本]                               │
│ v12  完成第一版结构   访客-alice  10:24  │
│      +3 / -1      [预览] [对比]          │
│ v11  ...                                 │
└──────────────────────────────────────────┘

预览横幅：正在预览 v12（只读）｜返回当前
对比视图：变更统计 + 结构变更列表 + 帖子文本 diff
```


