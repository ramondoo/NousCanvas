# Nous Canvas 文档

Nous Canvas 是一个自托管的实时协作思维导图：每个节点可以展开为完整笔记，支持快照历史与对比、AI 整理、多账号与分享，也可以不注册先在 `/try` 试用。

## 文档索引

- [architecture.md](./architecture.md) — 架构与实现：代码结构、数据模型、实时协作、账号权限、快照/Diff、AI、API、限额、测试、已知限制
- [config.md](./config.md) — 配置参考：全部配置项、取值关系、本地离线 vs 线上部署、启动校验与常见坑
- [deploy.md](./deploy.md) — 部署与配置：Docker、HTTPS 反代、AI/SMTP/第三方登录的接入步骤（逐项配置说明见 [config.md](./config.md)）
- [backup.md](./backup.md) — 备份与恢复演练：一致性快照、manifest 校验、灾难恢复、RPO/RTO
- [roadmap.md](./roadmap.md) — 长期决策、已完成范围与下一步

> 文档只保留**当前有效**的内容；过程记录与已被实现推翻的设计稿已删除，需要时可在 git 历史中查看。

## 当前能力

| 领域 | 已实现 |
|---|---|
| 编辑 | 键盘建树（Tab/Enter/F2/Delete）、拖拽改结构/排序、多选与框选、子树复制粘贴、撤销重做 |
| 结构 | 普通子节点 + 引用子节点（DAG，防环）、折叠、显示层级、聚焦与面包屑、两种自动布局 |
| 内容 | 节点帖子（Milkdown：表格/代码/图片/LaTeX）、标签、标签过滤、名称+标签组合搜索 |
| 协作 | 每文档 WebSocket presence（在线与选中）、Yjs 增量同步、离线缓存、按本地用户撤销 |
| 账号 | 邮箱注册/登录、可选邮箱验证、Google/Apple/微信/QQ/飞书/钉钉登录、管理员 |
| 文档 | 多文档、owner/editor、邮箱邀请、图片按文档鉴权、空账号自动创建默认文档、节点级 HTTP API（增/删/改/移动，同步到协作者） |
| 试用 | `/try` 免注册沙盒（默认 2h），可原地升级为正式账号并保留全部内容 |
| 历史 | 手动保存快照、只读预览、结构与帖子行级 Diff；可把旧快照**恢复为当前工作区**（覆盖前提示，暂不支持导出） |
| AI | 摘要、完整报告、文字生成导图、自然语言修改（失败自动回落本地规则，可整体关闭） |
| 运维 | SQLite + uploads 备份、恢复演练、Docker 单镜像部署 |
| 管理 | `/admin` 统计页（用户/文档/快照/图片/反馈存量、按天增长、AI 调用次数与 token/耗时，仅 `NOUSCANVAS_ADMIN_EMAILS`） |
| 体验 | 中英文界面、演示模式、可拖动弹窗、HUD 性能观测 |

## 快速开始

```bash
cp config/env.example config/env   # 填 AI_API_KEY，或设 AI_DISABLED=1
chmod 600 config/env
cd server && npm ci && npm start
# http://localhost:8787
```

完整部署（Docker、HTTPS、第三方登录、SMTP）见 [deploy.md](./deploy.md)。

## 维护约定

- 行为变化时同步更新 `architecture.md` 对应章节（API、协议、表结构、限额）。
- 配置项增删改时同步 `config/env.example`、`config.md` 和 `server/src/config.js` 的启动校验。
- 修改 `web/*.js` / `web/*.html` 后把页面里的 `?v=` 版本号（当前 `p5v32`）和 `APP_VERSION` 一起递增，避免浏览器继续用旧缓存。
- 运维步骤只写在 `deploy.md` / `backup.md`，其他文档引用而不复制。
- 规划与取舍写在 `roadmap.md`；已完成的里程碑从路线图中删除，不保留过程流水账。
