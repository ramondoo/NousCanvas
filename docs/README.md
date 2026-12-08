# Nous Canvas 文档

纯 Web 的思维导图单页应用。V1：**单一共享文档、云端存储、无用户隔离**，聚焦核心思考体验。

## 文档索引
- [requirements.md](./requirements.md) — 需求定稿 v1.4
- [architecture.md](./architecture.md) — 架构设计（模块划分、内核、后端接口、目录、落地步骤）
- [m0-validation-plan.md](./m0-validation-plan.md) — M0 技术验证方案（布局 / 投影 / 性能）
- [m0-results.md](./m0-results.md) — M0 验证结果（25/25 逻辑测试、6/6 浏览器验证、Go/No-Go）
- [m1-progress.md](./m1-progress.md) — M1 进展（加/改/删节点、撤销重做、键盘流、右键菜单）
- [b1-backend.md](./b1-backend.md) — B1 后端持久化（Node + Fastify + SQLite 单文档、自动保存）
- [b2-realtime.md](./b2-realtime.md) — B2 实时同步与在线状态（WebSocket、presence、远端更新）
- [post-editor.md](./post-editor.md) — 节点帖子编辑器（Milkdown，右键「编辑帖子…」）
- [versioning.md](./versioning.md) — 版本管理（V1 只读历史 + V2 Diff；无恢复/导出）
- [backup.md](./backup.md) — 备份与恢复演练（SQLite + uploads + manifest 校验）
- [crdt.md](./crdt.md) — P3 CRDT（Yjs 模型、WS 协议、离线缓存、撤销、限制）
- [accounts.md](./accounts.md) — P4 多文档/账号/邀请/权限与迁移
- [roadmap.md](./roadmap.md) — 路线图 v2（多文档+账号+分享；不做分支合并；工程化后置）


- [images/](./images) — README 内嵌动图：`demo-edit.gif`（键盘编辑）、`demo-post.gif`（帖子）、`demo-versions.gif`（版本历史）、`demo-diff.gif`（版本对比），由 `scripts/record-demo.mjs` 驱动 Safari 录制生成


## 里程碑
M0 技术验证 → M1 编辑器内核 → M2 层级·聚焦·路径导航 → M3 上云 → M4 导入导出 → M5 打磨

## 状态
已实现：M0 布局/投影/聚焦/引用、M1 编辑、B1 持久化、B2 实时在线、帖子编辑器、**P1 版本 V1（只读历史）**、**P2 版本 Diff（结构 + 帖子行级）**、**P0 备份/恢复演练**、**P3 CRDT（Yjs）**、**P4 多文档+账号+邀请**、**P5 试用沙盒 `/try`（免登录，原地升级为账号）**。
下一步：P0 剩余项（上传校验/E2E/TLS 例外）、P5 体验/导出。
