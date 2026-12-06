# Nous Canvas 架构设计文档 v1.0

> 配套需求：`requirements.md`（v1.4）。纯 Web、单一共享文档、云端存储、无用户隔离；
> 核心能力：键盘流编辑 + 自动布局 + 层级显示 + 节点聚焦 + 路径导航。
> 本文只做设计，不含实现代码。

## 1. 范围与非目标

### 1.1 范围（V1）
- 单页 Web 应用（桌面浏览器）
- 一张共享思维导图，云端自动保存
- 编辑器内核（建树 / 编辑 / 拖拽 / 撤销）、两种自动布局（向右逻辑图、左右平衡图）
- 显示层级设定、节点聚焦、面包屑路径导航
- 大纲视图联动、搜索、导入导出（PNG/SVG/Markdown、导入 Markdown）

### 1.2 非目标（V1 不做）
用户 / 登录 / 权限、多文档、移动端适配、桌面客户端、组织架构图、主题美化、
实时协作、AI、评论、XMind 兼容、富文本、强离线。

## 2. 系统总览

上下文：单一前端 SPA + 极简后端（单文档存储），无认证。

```
            ┌───────────────────────────────┐
            │           浏览器（SPA）          │
            │  UI 外壳  ──  Editor Core        │
            │   (React)     (framework-agnostic)│
            │                │ command          │
            │           Store(状态)            │
            │                │ DocumentStore    │
            └────────────────┼─────────────────┘
                             │ HTTPS (JSON)
            ┌────────────────▼─────────────────┐
            │        极简后端 API               │
            │     GET / PUT /api/document      │
            │                │                 │
            │   Postgres（单行 JSONB）          │
            └──────────────────────────────────┘
```

分层：
1. **core**（领域内核，纯 TS，无 React）：模型、命令、历史、布局、可见性投影、几何、选择。
2. **render**（渲染）：Canvas 图形层 + DOM 覆盖层（编辑输入 / 悬浮 UI）、视口（缩放平移）。
3. **state**（状态）：Zustand store，桥接 core 与 UI。
4. **ui**（外壳）：工具栏、大纲、面包屑、搜索、对话框。
5. **services**（服务）：持久化（云）、导入导出、自动保存。

## 3. 架构原则

- **P1 内核与 UI 解耦**：core 不依赖 React / DOM，可独立单测。
- **P2 命令模式**：所有文档变更 = Command（apply / invert），天然撤销 + 未来协作 op-log。
- **P3 单向数据流**：UI 派发命令 → core 更新模型 → store 通知 → 渲染。
- **P4 投影管线**：模型 →（可见性投影）→（测量）→（布局）→ 渲染；布局只算「当前可见」节点。
- **P5 存储适配器**：DocumentStore 接口隔离云端 / 未来本地 / 多文档。
- **P6 协作就绪**：UUID、updatedAt、墓碑软删、命令序列，未来可合并。
- **P7 性能优先**：Canvas 绘制 + 视口裁剪 + 文本测量缓存，面向大图。

## 4. 前端模块划分

| 模块 | 路径 | 职责 | 依赖 |
|---|---|---|---|
| core/model | packages/core/src/model | Document/Node/Edge 类型与纯函数 | 无 |
| core/commands | packages/core/src/commands | 增删改节点、重排、批量、逆命令 | model |
| core/history | packages/core/src/history | 撤销/重做栈、事务与合并 | commands |
| core/visibility | packages/core/src/visibility | 折叠、层级限制、聚焦 → 可见树 | model |
| core/layout | packages/core/src/layout | tidy-tree 布局（逻辑 / 平衡） | model, measurement |
| core/measurement | packages/core/src/measurement | 节点尺寸测量（Canvas measureText，带缓存） | - |
| core/geometry | packages/core/src/geometry | 命中测试、矩形、坐标变换 | - |
| core/selection | packages/core/src/selection | 选择集、多选、框选 | geometry |
| render/canvas | apps/web/src/render/canvas | 图形绘制（节点 / 连线 / 折叠点） | core |
| render/overlay | apps/web/src/render/overlay | 编辑输入框、悬浮工具条 | core |
| render/viewport | apps/web/src/render/viewport | 缩放、平移、坐标变换 | geometry |
| state/store | apps/web/src/state | Zustand：doc / view / selection / focus / ui | core |
| services/persistence | apps/web/src/services/persistence | DocumentStore 实现（云） | - |
| services/export | apps/web/src/services/export | PNG / SVG / Markdown 导出 | core |
| services/import | apps/web/src/services/import | Markdown 导入 | core |
| ui/* | apps/web/src/ui | 工具栏、大纲、面包屑、搜索 | state |

包结构（pnpm workspace）：`packages/core`（框架无关内核）、`apps/web`（React + Vite）、`apps/server`（极简 Node 后端）。

## 5. 编辑器内核结构

### 5.1 数据模型（协作就绪）

```ts
Document { id: string; schemaVersion: number; rootId: string;
           nodes: Record<string, Node>; edges: Edge[];
           createdAt: number; updatedAt: number; }
Node     { id: string; parentId: string | null; children: string[]; // 普通子节点(有序)
           refs: string[];                                          // 引用子节点(指向已有节点)
           text: string; collapsed?: boolean; deleted?: boolean;
           createdAt: number; updatedAt: number; }
Edge     { id: string; type: 'relation' | 'boundary' | 'summary';
           from: string; to: string; label?: string; }
```

要点：扁平 `nodes` 映射（O(1) 访问、易 diff）；树用 `parentId + 有序 children` 表达；
`edges` 为第二层（关系线 / 外框 / 概要），不混入树；`deleted` 墓碑软删；UUID + `updatedAt` 为未来合并准备。

### 5.2 命令模式

```ts
interface Command { type: string; label: string;
                    apply(doc: Document): Document;  // 纯函数返回新文档
                    invert(doc: Document): Command; } // 生成逆命令
```

`CommandBus.dispatch(cmd)`：执行 apply → 生成逆命令 → 压入 history → 触发渲染与自动保存调度。

### 5.3 历史（undo / redo）
- `undoStack` / `redoStack`，上限可配（默认 ≥ 50）。
- 支持合并（如连续文本输入合并为一条）、事务（批量操作作为单个撤销单元）。

### 5.4 投影管线（核心）

```
rawDoc
 → projectVisibility(doc, { focusRootId, depthLimit })  // 可见节点集合 + 可见树
 → measure(visibleNodes)                                 // 尺寸，缓存 key = text+style+font
 → layout(visibleTree, { mode })                          // 'logicRight' | 'balanced'
 → LayoutResult { positions: Map<id, Rect>, edges: Path[] }
 → render
```

**关键**：折叠 / 层级 / 聚焦都在投影阶段处理，布局永远只面对「可见树」，
时间复杂度只与屏上节点数相关，而非全量节点——这是大图性能的基础。

### 5.5 布局算法
- **tidy-tree（Reingold–Tilford / Buchheim 改进）**：支持变宽节点、子树不重叠、父节点垂直居中于子群。
- **逻辑图（向右）**：单侧水平生长。
- **平衡图（左右）**：按子树体量把第一层子节点分配到左右两侧，各自跑 tidy-tree。
- 复杂度 O(n)；V1 每次变更全量重算（n = 可见节点数），后续可改增量。

### 5.6 选择
- 单选 / 多选集合；框选（矩形与节点矩形相交）；焦点节点单独标记。

## 6. 渲染方案

### 6.1 选型：Canvas 图形 + DOM 覆盖
- **图形层**：单张 Canvas 绘制所有可见节点（矩形 / 文本）与连线（贝塞尔曲线）。
  - 优点：2000 节点性能可控、绘制自由。
  - 命中测试不依赖 DOM：用布局矩形 + 坐标变换做 point-in-rect（O(n) 或加空间网格优化）。
- **DOM 覆盖层**只承载：正在编辑的节点输入框、悬浮工具条、右键菜单（绝对定位对齐到节点）。
- 面包屑、工具栏、大纲面板属于 Canvas 外的普通 HTML UI。

### 6.2 视口与变换
- `viewport = { scale, tx, ty }`；屏幕坐标 = 世界坐标 × scale + translate。
- 缩放围绕光标锚点（滚轮 / 触控板 / 按钮）；平移用空白拖拽 / 中键 / 空格拖拽。
- 高 DPI：canvas 按 `devicePixelRatio` 缩放。

### 6.3 绘制与性能
- `requestAnimationFrame` 驱动，脏标记（dirty）合并重绘。
- 视口裁剪：只绘制与视口相交的节点 / 连线。
- 文本测量缓存；V1 样式简化（无主题）。
- 目标：编辑 300 节点流畅、查看 2000 节点可接受。

## 7. 状态管理与数据流

Zustand store 切片：
- `docSlice`：Document（模型）
- `viewSlice`：viewport、focusRootId、depthLimit、editingNodeId、selection
- `uiSlice`：面板开合、搜索、弹窗

数据流：

```
UI 事件 → dispatch(Command) → core 更新 doc → store setState
        → 订阅者：
           (a) 重新投影 / 布局 / 重绘（rAF 节流）
           (b) 调度自动保存（防抖 800ms + 失焦 / 关页 flush）
```

## 8. 聚焦 / 层级 / 面包屑

- **显示层级 `depthLimit`**：投影阶段，深度超过 `depthLimit` 的子孙节点折叠不可见（除非该分支显式展开）。
- **聚焦 `focusRootId`**：
  - 投影时以 `focusRootId` 为根，只保留其子树。
  - 面包屑 = 从 `document.root` 到 `focusRootId` 的 `parentId` 路径；点击任一级切换聚焦；
    「退出聚焦」置空回到全图。
  - 聚焦节点渲染为「根」样式高亮（V1 简单标记）。
- **与编辑不冲突**：单击 = 选中；双击或工具条「聚焦」按钮 = 进入聚焦。
- 大纲视图与画布共享同一投影结果（大纲同样受 focus / depth 影响）。

## 9. 后端与单文档接口

### 9.1 职责
- 提供唯一一张图的读写；**无认证、无用户隔离**（V1 明确接受）。
- 数据持久化到数据库单行。

### 9.2 技术建议
- **方案 A（推荐，快）**：Supabase / Postgres，表
  `documents(id text pk default 'shared', schema_version int, content jsonb, updated_at timestamptz)`。
- **方案 B（可控）**：Node（Fastify）+ Postgres（pg），自写 2 个路由；后续控权限 / 协作演进更自由。
- 接口契约一致，二者可替换。

### 9.3 接口契约

```
GET /api/document
  200 → { schemaVersion, updatedAt, content: Document }
  若不存在 → 200 返回默认空图（含根节点）

PUT /api/document
  body: { schemaVersion, content: Document }
  200 → { updatedAt }
  冲突策略（V1）：last-write-wins（后保存覆盖），不做合并
  校验：schemaVersion 兼容性、基本结构校验

GET /api/health → { ok: true }
```

### 9.4 数据迁移与版本
- `content` 内含 `schemaVersion`；后端另存 `schema_version` 列便于查询。
- 读取时若版本落后，前端运行迁移函数链 `migrate(doc)`（纯函数）。

### 9.5 安全（V1 取舍）
- 无认证 → 任何能访问站点者可编辑共享图。仅用于内测 / 演示；公网上线前需加访问限制（后续）。

## 10. 目录规划（pnpm workspace）

```
NousCanvas/
├─ docs/
│  ├─ requirements.md        # 需求定稿 v1.4
│  ├─ architecture.md        # 本文
│  └─ m0-validation-plan.md  # 技术验证
├─ packages/
│  └─ core/
│     └─ src/
│        ├─ model/
│        ├─ commands/
│        ├─ history/
│        ├─ visibility/
│        ├─ layout/
│        ├─ measurement/
│        ├─ geometry/
│        ├─ selection/
│        └─ index.ts
├─ apps/
│  ├─ web/                   # React + Vite
│  │  └─ src/
│  │     ├─ render/{canvas,overlay,viewport}/
│  │     ├─ state/
│  │     ├─ services/{persistence,export,import}/
│  │     ├─ ui/{shell,toolbar,outline,breadcrumb,search}/
│  │     ├─ App.tsx
│  │     └─ main.tsx
│  └─ server/                # 极简 API（可选，或直接用 Supabase）
│     └─ src/{index.ts,routes/document.ts,db/}
├─ package.json
└─ pnpm-workspace.yaml
```

说明：先做 `apps/web` + `packages/core`（内核可本地临时存），M3 再接 `apps/server` 或 Supabase。

## 11. 关键技术决策与权衡

| 决策 | 选择 | 理由 | 备选 / 回退 |
|---|---|---|---|
| 渲染 | Canvas + DOM 覆盖 | 大图性能、命中可控 | 全 SVG（简单但大图慢） |
| 布局 | tidy-tree（Buchheim） | 变宽节点、不重叠 | 简单层叠布局（回退） |
| 状态 | Zustand | 轻量、易接 core | Redux |
| 内核位置 | 独立包 core | 解耦、可测 | 与 web 混写（不推荐） |
| 后端 | Supabase 或 Fastify + PG | 快 vs 可控 | 接口一致可替换 |
| 并发 | last-write-wins | V1 最简 | 乐观锁（后续） |
| 存储 | 单行 JSONB | 最简单 | 关系表（后续多文档） |

## 12. 为未来协作 / 多用户预留

- 模型带 `ownerId`（V1 统一 `'shared'`）、`updatedAt`、`deleted` 墓碑。
- 命令可序列化为 op-log（命令 = 最小变更单元）。
- `DocumentStore` 可扩展为 `SyncEngine`（push / pull / subscribe）。
- 单文档 → 多文档：加 `documents` 表 + `documentId` 维度即可。
- 权限 / 隔离：在 API 层加认证与 `ownerId` 过滤，模型无需大改。

## 13. 落地步骤（任务拆分）

**M0 技术验证**（详见 `m0-validation-plan.md`）
- S0 搭建 workspace + core 空壳 + Vite 页面
- S1 布局引擎 spike（逻辑图 / 平衡图）
- S2 投影 / 聚焦 / 层级 spike
- S3 大图性能 spike（Canvas 2000）
- 产出 go/no-go 结论

**M1 编辑器内核**
- T1 model + 命令 + 历史
- T2 测量 + 布局接入
- T3 Canvas 渲染 + 视口（缩放 / 平移）
- T4 键盘流编辑 + 编辑覆盖层
- T5 本地临时存（内存 / IndexedDB）

**M2 层级·聚焦·路径导航**
- T6 折叠 / 层级深度
- T7 聚焦 + 面包屑
- T8 大纲联动 + 搜索

**M3 上云**
- T9 后端 / 接口 + 自动保存 + 冲突策略
- T10 加载 / 迁移

**M4 导入导出**
- T11 PNG / SVG 导出
- T12 Markdown 导入 / 导出

**M5 打磨**
- T13 拖拽改结构 / 排序、多选、子树复制粘贴完善
- T14 快捷键面板、空状态、错误提示

## 14. 风险与未决

- 平衡布局的「分侧策略」需实测美观度（按子树体量分左右）。
- Canvas 文本编辑覆盖层对齐（缩放 / 滚动时）需细致处理。
- 2000 节点在低端机可能需降级为只读 / 降帧，阈值由 M0 确定。
- 无认证存在公网误用风险，V1 限内测 / 演示。
- Markdown 导入的多根 / 层级处理规则待定。

## 15. 引用子节点（复用 / DAG 扩展）

### 15.1 语义
- 子节点分两类：**普通子节点**（`children`）与**引用子节点**（`refs`）。
- 引用子节点指向一个已存在节点，展示其内容与子树；**不改变**目标节点的父节点（目标保留其“家”位置）。
- **实时联动**：同一节点只存一份，任何位置的编辑影响所有出现（单一数据源），以此解决重复子节点问题。
- 折叠按节点共享；引用在视觉上以**虚线 + ↗** 标识（仅入口节点标记为引用，其子树内部为普通边）。

### 15.2 数据模型变更
`Node` 增加 `refs: string[]`；`children` 仍为普通子节点。文档由“树”变为“带引用的 **DAG（有向无环图）**”。

### 15.3 实例树（Instance Tree）
同一节点可出现多次，故布局/命中/聚焦不能再用 `nodeId` 作为显示单元：
- 投影时把「放置（placement）」展开为**实例**：root 及每个 `children`/`refs` 链接各生成一个实例，实例 id 用路径编码（如 `root#0#0`）。
- 每个实例记录：`nodeId`（共享内容）、`kind`（normal / ref / root）、父实例、子实例。
- 布局、命中、聚焦、面包屑均基于**实例 id**；节点内容仍共享（`nodeId`）。
- 聚焦以实例路径定位；面包屑显示祖先实例路径（引用项带 ↗）。

### 15.4 防环与规模保护
- 引用前 `wouldCreateCycle`：若目标子树可达父节点（含既有引用路径）则拒绝创建。
- 投影时以祖先栈二次防环；并设 `maxInstances` 上限，避免引用放大导致实例爆炸。

### 15.5 待定（产品）
- 删除被引用节点的处理（阻止 / 引用置空 / 级联）——V1 暂不做节点删除。
- 引用的折叠是否逐实例独立（当前按节点共享）。





