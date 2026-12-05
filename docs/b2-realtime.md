# B2 实时同步与在线状态

## 技术
- WebSocket 使用 `ws` 包（`@fastify/websocket` 安装在此机不稳定，改用更轻的 `ws`，直接挂到 Fastify 的 http server）。
- 端点：`ws://<host>/ws`。
- 服务端维护在线客户端表；文档保存（PUT）后广播；客户端连接/断开/选中变化都会广播 presence。

## 消息协议
```
client -> server: { type:'join', clientId, name, color }
server -> client: { type:'welcome', clientId, revision }
client -> server: { type:'presence', selection: { nodeId, text } | null }
server -> all:    { type:'presence', users: [{ clientId, name, color, selection }] }
server -> all:    { type:'doc', revision, updatedAt, clientId }   // PUT 后广播
```

## 前端行为
- 连接 `/ws`，自动重连（2s 退避）。
- 右上「在线」面板列出在线用户与各自当前选中节点；画布上他人选中的节点显示对应颜色的描边与名字。
- 保存时带 `X-Client-Id`；收到他人 `doc` 广播：
  - 本地无未保存改动 → 自动重新拉取 `/api/document` 并刷新（不跳视图）；
  - 本地有未保存改动 → 底部提示「有他人更新了文档 · 刷新」，点击后拉取。
- HUD 增加「在线 N」与版本 `v m1s5`。

## 版本
- 文档 `revision` 自增；GET/PUT 返回 revision；客户端记录当前 revision。

## 测试
```bash
cd server
node test/ws-smoke.mjs
```
验证：两个 WS 客户端上线（presence users≥2）、选中消息互通、PUT 后双方都收到 doc 广播。

## 身份模型（当前）
- 无账号登录；匿名身份 `clientId` 存 **sessionStorage**。
- 同一标签刷新：同一用户；关闭标签后重开：新访客。
- 不同浏览器/不同进程、同一浏览器的新标签：不同 clientId → **不同用户**。
- 复制标签页可能复制 sessionStorage → 同 clientId；服务端按 clientId **合并为同一用户**（一个用户可挂多个连接，广播发到所有连接）。
- **强制两个页面同一用户**：地址带相同 `?cid=`，例如
  `http://localhost:8787/?cid=alice`（两个页面都用这个）→ 同一 clientId、同一用户。
  不带 `cid` 时保持“每标签独立”。
- 同一 clientId 的多个页面用**每连接的 `connId`** 区分来源：一个页面保存时，另一个同用户页面仍会重新拉取（不会因为是“自己人”而漏刷）。

## 限制（B3 处理）
- 仍是 **last-write-wins**：并发编辑会覆盖；`revision` 目前只用于提示/广播，不做合并。
- 无账号/权限；presence 为匿名访客。
- B3：接 Yjs CRDT，解决并发冲突与离线合并。
