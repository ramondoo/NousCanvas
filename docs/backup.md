# 备份与恢复演练

> 快照历史可以把旧快照恢复到当前工作区，但恢复只覆盖文档内容，**不能替代数据库备份**。
> 备份必须同时包含 SQLite 数据库和帖子图片，且要定期做**恢复演练**。
> 部署方式见 [deploy.md](./deploy.md)，数据模型见 [architecture.md](./architecture.md)。

## 1. 备份范围

```text
server/data/nouscanvas.db      # 文档、revision、snapshots
server/data/uploads/       # 帖子里的图片
```

`snapshots` 表在同一个 SQLite 中，会随数据库一起备份。`uploads/orphans/` 是启动对账时移出的未引用文件，也会随 `uploads/` 一并备份，便于事后人工确认。

不包含：环境变量（`config/env`）、代码。这些属于部署配置，需单独管理。

## 2. 立即备份

```bash
cd server
npm run backup
```

默认产物：

```text
server/backups/nouscanvas-YYYYMMDD-HHMMSS/
  nouscanvas.db
  uploads/
  manifest.json
```

`manifest.json` 包含：

- 创建时间
- DB 大小 / sha256 / `PRAGMA integrity_check`
- 文档数、快照数、当前节点数、revision
- 每个上传文件的相对路径 / 大小 / sha256

自定义位置 / 保留数量：

```bash
node scripts/backup.mjs --out /path/to/backup --keep 24
NOUSCANVAS_DATA_DIR=/path/to/data node scripts/backup.mjs
```

- `--keep N`：只保留最近 N 份（默认 24）；`--keep 0` 关闭自动清理。
- `VACUUM INTO` 生成**一致性快照**，服务运行中也可以备份。
- 备份会校验 DB 完整性和上传文件；失败时退出码非 0。

## 3. 定时与异地

示例 cron（每小时一次）：

```cron
0 * * * * cd /path/to/NousCanvas/server && "$(command -v node)" scripts/backup.mjs >> /tmp/nouscanvas-backup.log 2>&1
```

建议：

- 每小时一份，保留 24 份
- 每天再同步到另一块磁盘/对象存储
- 备份目录不要只和数据库在同一块磁盘

示例异地同步（按实际目标修改）：

```bash
rsync -a server/backups/ user@backup-host:/srv/nouscanvas-backups/
```

## 4. 恢复演练（不碰线上）

```bash
cd server
npm run restore:drill -- "$(ls -d backups/nouscanvas-* | tail -1)" --cleanup
```

脚本会：

1. 读 `manifest.json`，校验 DB 和所有 uploads 的 sha256
2. 在临时目录恢复一份数据
3. 校验 DB `integrity_check`、文档/快照/节点/图片数量
4. 用随机端口启动一个**隔离服务**
5. 请求 `/`、目标文档的 `/api/documents/:id/content` 与 `/snapshots`、`/uploads/...`
6. 退出并（`--cleanup` 时）删除临时目录

> 目标文档的选取规则：取最近更新的文档。`manifest.json` 里的 `contentNodes`
> 用同一规则统计；备份里一篇文档都没有时（空库）跳过文档校验。

预期输出类似：

```json
{
  "ok": true,
  "mode": "drill",
  "temporaryTarget": true,
  "source": { "integrity": "ok", "documents": 1, "snapshots": 2, "nodes": 89, "uploads": 1 },
  "restored": { "integrity": "ok", "documents": 1, "snapshots": 2, "nodes": 89, "uploads": 1 },
  "api": { "pageOk": true, "documents": 1, "docId": "d_1a2b3c4d", "docOk": true, "nodes": 89, "snapshots": 2, "uploadChecked": 1, "uploadOk": 1 },
  "elapsedMs": 376
}
```

常用参数：

```bash
# 保留临时恢复目录，便于检查
npm run restore:drill -- /path/to/backup

# 只校验并恢复到指定目录，不启动服务
npm run restore:drill -- /path/to/backup --target /tmp/nouscanvas-restore --no-start
```

## 5. 实际恢复（灾难恢复）

> 线上服务必须先停止；不要在服务运行时覆盖 `server/data`。

1. **先备份当前损坏/可疑数据**（保留证据）：

```bash
cd server
npm run backup -- --out backups/pre-restore-$(date +%Y%m%d-%H%M%S)
```

2. 停止服务（按部署方式）：

```bash
pkill -f 'node src/server.js'
```

3. 恢复到真实数据目录：

```bash
npm run restore:drill -- /path/to/backup \
  --target /path/to/NousCanvas/server/data \
  --force --no-start
```

`--force` 会替换目标目录下的 `nouscanvas.db`、`nouscanvas.db-wal/-shm` 和 `uploads/`；其他文件保留。  
请确认目标路径正确。

4. 启动并检查：

```bash
npm start
curl -s http://localhost:8787/api/ready
```

> 恢复后要确认真能读写，而不只是进程活着：`/api/ready` 会检查数据库读写、data/uploads 可写和磁盘余量。

5. 打开页面并登录：文档列表、节点、帖子、图片、快照列表与 Diff 均应正常。

## 6. RPO / RTO

| 指标 | 含义 | 建议 |
|---|---|---|
| RPO | 最多能丢多少数据 | 每小时备份 → 最坏丢 1 小时 |
| RTO | 从决定恢复到服务可用 | 小库目标 ≤ 30 分钟 |

恢复演练要记录实际耗时；本机演练（89 节点/2 快照）约 1 秒内完成（不含人工操作）。

## 7. 注意事项

- 不要把 `cp nouscanvas.db` 当作生产备份；使用 `backup.mjs` 的 `VACUUM INTO`。
- 只恢复 DB 不恢复 `uploads/`，帖子图片会丢失。
- 备份文件包含完整文档和快照，按敏感数据管理；异地存储注意权限/加密。
- `--cleanup` 只删除脚本创建的临时恢复目录；显式 `--target` 不会自动删除。
- 快照恢复只覆盖文档内容，不能修复数据库损坏，也不能恢复账号/权限或上传文件。
- 建议每周至少跑一次恢复演练，重大部署前再跑一次。

## 8. 上线检查

- [ ] 配置每小时 cron + 异地同步
- [ ] 每周至少跑一次恢复演练，并记录实际 RTO
- [ ] 备份目录与数据库不在同一块磁盘，按敏感数据管理权限
