# 前端（`spike/`）

> 目录名是历史遗留：这里已经是**生产前端**，由后端直接静态托管，不是一次性原型。
> 架构与模块说明见 [docs/architecture.md](../docs/architecture.md)。

## 运行

推荐通过后端启动（同源 API、登录、协作都可用）：

```bash
cd server && npm start
# http://localhost:8787
```

只调布局/渲染时也可以起一个纯静态服务器，但登录、保存与协作不可用：

```bash
python3 -m http.server 8080 --directory spike
```

## 文件

| 文件 | 职责 |
|---|---|
| `index.html` | 编辑器页与全部面板/弹窗 DOM |
| `landing.html` + `landing.js` | 未登录介绍页 |
| `core.js` | 纯逻辑内核（全局 `MM`）：模型、实例树、投影、布局、Diff、命令、History |
| `app.js` | Canvas 渲染、交互、自动保存、WebSocket/CRDT、版本与 AI 面板 |
| `i18n.js` | 中英文文案，`window.T()`；缺失翻译回退中文源文案 |
| `vendor/` | `milkdown.js`、`crdt.js` 与 KaTeX 字体（由 `editor/` 构建） |
| `tests/core-tests.js` | 内核断言与性能打点 |
| `run-tests.sh` | 用 macOS JavaScriptCore 跑内核自测 |

## 修改约定

- `core.js` 不依赖 DOM，新增算法优先放这里并补 `tests/core-tests.js` 断言。
- `app.js` 只做渲染、事件、网络与 UI 状态；文案一律走 `T('中文源文案')`，HTML 用 `data-i18n`。
- `vendor/` 是构建产物，不要手改：

```bash
cd editor && npm run build:all
```

## 调试参数

| 参数 | 作用 |
|---|---|
| `?hud=0` | 隐藏底部 HUD |
| `?lang=zh` / `?lang=en` | 固定界面语言（会记住） |
| `?demo=1` | 自动演示模式 |
| `?try=1` | 以试用沙盒模式打开 |

内核自测：

```bash
./spike/run-tests.sh
```
