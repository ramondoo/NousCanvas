# 帖子编辑器（Milkdown）

## 数据模型
- 每个节点在原有 `text`（标题）之外增加 `post`（Markdown 字符串）。
- `post` 随整个文档 JSON 一起保存到后端；克隆/粘贴/引用都保留。
- 引用节点编辑帖子时写的是共享 `nodeId`，所有引用处同步。
- 有帖子的节点在画布上显示 `▤` 标记。

## 交互
- 节点右键菜单新增「**编辑帖子…**」。
- 点击后打开一个**卡片式帖子页面**（全屏遮罩 + 居中卡片），标题为节点标题，正文用 **Milkdown** 编辑。
- 编辑即写入 `node.post` 并触发防抖自动保存（800ms）；页面显示「自动保存中…/已自动保存」。
- 点「完成」或 `Esc` 关闭；关闭时记录一次撤销快照（可 `Cmd/Ctrl+Z` 撤回本次帖子编辑）。
- Milkdown 加载失败时自动退化为 **textarea（Markdown）**，功能仍可用。

## 构建（vendor 打包）
Milkdown 通过 esbuild 打包成本地脚本，运行时不依赖 CDN：
```bash
cd editor
npm install --strict-ssl=false   # 本机证书链问题，仅本地开发
npm run build                    # 输出 spike/vendor/milkdown.js
```
- 源文件：`editor/milkdown-entry.js`（@milkdown/core + preset-commonmark + plugin-listener）
- 产物：`spike/vendor/milkdown.js`（已提交，直接可用）
- 编辑器按需加载：首次打开帖子页时才插入该脚本。

## 样式
未引入 Milkdown 主题 CSS，使用项目内 `.post-editor .ProseMirror` 的“帖子排版”样式（标题、列表、引用、代码块、分隔线、链接等）。

## 当前限制
- 仅 CommonMark 基础能力（无斜杠菜单/工具栏、无图片上传等扩展）。
- 仍为 last-write-wins；并发帖子编辑的合并留给 B3（Yjs）。
