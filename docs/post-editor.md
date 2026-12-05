# 帖子编辑器（Milkdown Crepe）

## 数据模型
- 每个节点在 `text`（标题）之外增加 `post`（Markdown 字符串）。
- `post` 随文档 JSON 保存到后端；克隆/粘贴/引用都保留；有帖子的节点在画布显示 `▤`。
- 引用节点编辑帖子写共享 `nodeId`，所有引用处同步。

## 交互
- 节点右键菜单 →「**编辑帖子…**」→ 卡片式帖子页面。
- 使用 **Milkdown Crepe**：
  - 常驻顶部工具栏（TopBar）+ 选中浮动工具栏（Toolbar）
  - 斜杠菜单（`/`）、块手柄、链接提示
  - 图片块、表格、代码块
  - **LaTeX**：行内 `$...$`、块级 `$$...$$`，KaTeX 渲染（斜杠菜单也可插入公式块）
- 编辑即写 `node.post`，800ms 防抖自动保存；页面显示「自动保存中…/已自动保存」。
- 「完成」或 `Esc` 关闭；关闭时记录一次撤销快照。
- Crepe 加载失败时退化为 textarea（Markdown）。

## 图片上传
- 帖子内插入图片 → Crepe ImageBlock 调用 `onUpload(file)`。
- 前端把文件读成 dataURL，POST `/api/upload`。
- 后端保存到 `server/data/uploads/`，返回 `/uploads/<id>.<ext>`；
  支持 png/jpeg/gif/webp/svg，单张 ≤10MB。
- `GET /uploads/:file` 负责托管图片。

## 构建（vendor）
```bash
cd editor
npm install --strict-ssl=false
npm run build
```
- 源：`editor/milkdown-entry.js`（`@milkdown/crepe`，启用 TopBar/Toolbar/ImageBlock/Latex）
- 产物：`spike/vendor/milkdown.js`（约 2.7MB）+ `spike/vendor/milkdown.css` + KaTeX 字体
- 运行时不依赖 CDN；首次打开帖子页按需加载 JS/CSS。

## 限制
- 图片以本地文件存储，未做压缩/裁剪/CDN。
- 并发帖子编辑仍是 last-write-wins，合并留给 B3（Yjs）。
