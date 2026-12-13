# 前端（`web/`）

> 这里是**生产前端静态站点**，由后端直接托管；不需要构建，也不包含 npm 依赖。
> 架构与模块说明见 [docs/architecture.md](../docs/architecture.md)。

## 运行

推荐通过后端启动（同源 API、登录、协作都可用）：

```bash
cd server && npm start
# http://localhost:8787
```

只调布局/渲染时也可以起一个纯静态服务器，但登录、保存与协作不可用：

```bash
python3 -m http.server 8080 --directory web
# 打开 http://localhost:8080/editor.html
# （web/ 里没有 index.html，所以静态服务器的 / 只是目录列表）
```

## 文件

| 文件 | 职责 |
|---|---|
| `editor.html` | 编辑器页与全部面板/弹窗 DOM |
| `landing.html` + `landing.js` | 未登录介绍页 |
| `admin.html` + `admin.js` | 管理员统计页 `/admin`（仅 `NOUSCANVAS_ADMIN_EMAILS`；数据来自 `GET /api/admin/stats`） |
| `core.js` | 纯逻辑内核（全局 `MM`）：模型、实例树、投影、布局、Diff、命令、History |
| `editor.js` | Canvas 渲染、交互、自动保存、WebSocket/CRDT、快照与 AI 面板 |
| `i18n.js` | 中英文文案，`window.T()`；缺失翻译回退中文源文案 |
| `vendor/` | 运行时产物：`milkdown.js`、`crdt.js` 与 KaTeX 字体 |
| `tests/core-tests.js` | 内核断言与性能打点 |
| `run-tests.sh` | 用 macOS JavaScriptCore 跑内核自测 |

## vendor 构建

`vendor/` 是构建产物，不要手改。构建工程在 `tools/bundles/`：

```bash
cd tools/bundles
npm ci
npm run build:all
```

| 入口 | 产物 | 用途 |
|---|---|---|
| `milkdown-entry.js` | `vendor/milkdown.js`（`MyMilkdown`）+ CSS/字体 | 节点帖子编辑器（Milkdown Crepe） |
| `crdt-entry.js` | `vendor/crdt.js`（`MyCRDT`） | 打包 Yjs 与 `shared/yjs-model.js`，供 `editor.js` 做增量同步、离线缓存与按人撤销 |

> `crdt-entry.js` 与 Milkdown 无关，它只是另一个浏览器 bundle；把两者放在同一个构建工程里，是因为它们共用 esbuild 配置且产物都落在 `web/vendor/`。

## 修改约定

- `core.js` 不依赖 DOM，新增算法优先放这里并补 `tests/core-tests.js` 断言。
- `editor.js` 只做渲染、事件、网络与 UI 状态；文案一律走 `T('中文源文案')`，HTML 用 `data-i18n` / `data-i18n-title` / `data-i18n-placeholder` / `data-i18n-aria` / `data-i18n-content`。
- 改 `vendor/` 的源后重新执行 `npm run build:all`，并提交产物。

## 调试参数

| 参数 | 作用 |
|---|---|
| `?hud=0` | 隐藏底部 HUD |
| `?demo=1` | 自动演示模式 |
| `?try=1` | 以试用沙盒模式打开 |

内核自测：

```bash
./web/run-tests.sh
```
