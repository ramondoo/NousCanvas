# 部署 MyMind

## 1. 准备服务端配置

```bash
cp server/.env.example server/.env
chmod 600 server/.env
```

编辑 `server/.env`，至少填写：

```bash
DEEPSEEK_API_KEY=...
AI_MODEL=deepseek-flash
AI_BASE_URL=https://api.deepseek.com
```

生产环境建议同时配置：

```bash
# Docker 部署默认使用 HTTP 本地访问
MYMIND_COOKIE_SECURE=0
# 启用 HTTPS 后改为 1，并设置公开地址
# MYMIND_COOKIE_SECURE=1
# MYMIND_PUBLIC_URL=https://mind.example.com

# 邮箱验证（默认关闭：注册后直接登录、不发邮件）
MYMIND_EMAIL_VERIFICATION=0
# 设为 1 时注册需点击邮件确认链接，生产环境必须同时配置下面的 SMTP

# 邮件发送（仅在 MYMIND_EMAIL_VERIFICATION=1 时需要；不配置则开发环境只写 outbox）
MYMIND_SMTP_HOST=smtp.example.com
MYMIND_SMTP_PORT=587
MYMIND_SMTP_SECURE=0
MYMIND_SMTP_USER=...
MYMIND_SMTP_PASS=...
MYMIND_SMTP_FROM=MyMind <no-reply@example.com>
```

**不要把 `server/.env` 提交到 Git。**

## 2. 构建并启动

```bash
docker compose build
docker compose up -d
```

查看日志和健康状态：

```bash
docker compose logs -f --tail=100
curl http://127.0.0.1:8787/api/health
```

默认只绑定本机 `127.0.0.1:8787`，建议通过 HTTPS 反向代理对外提供访问。

### 首次部署：`data` 目录为空也可以

`server/data` 为空、甚至不存在都支持，服务启动时会自动完成初始化：

- 创建 `mymind.db` 及全部表结构（含后续版本的列迁移）
- 创建 `uploads/`（图片）
- 第一个注册的账号会自动创建默认文档「我的思维导图」
- 空库没有旧版 `shared` 文档，旧接口 `/api/document` 在首个账号认领前不可用；新前端不使用这些接口
- 首次启动前执行 `npm run backup` 会提示 `database not found`，属正常现象

注意（主要影响 Linux 原生 Docker）：

```bash
# 建议先在宿主机建好目录，并让容器内的 node 用户（uid 1000）可写
mkdir -p server/data
sudo chown -R 1000:1000 server/data
```

如果不想处理绑定挂载权限，可把 `docker-compose.yml` 的卷改成命名卷（镜像会带正确的属主）：

```yaml
volumes:
  - mymind-data:/app/data
# 并在文件末尾声明：
volumes:
  mymind-data:
```

macOS / Docker Desktop 的绑定挂载会自动映射权限，通常无需额外处理（本机已实测空目录可直接启动）。

## 3. 使用 HTTPS 反向代理

生产环境需要 HTTPS，否则登录 Cookie 不应以明文传输。设置：

```bash
MYMIND_PUBLIC_URL=https://mind.example.com
MYMIND_COOKIE_SECURE=1
```

Caddy 示例：

```caddyfile
mind.example.com {
    reverse_proxy 127.0.0.1:8787
}
```

Nginx 需要转发：

```nginx
location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

WebSocket 用于实时协作，必须保留 `Upgrade` / `Connection` 头。

## 4. 数据持久化

数据直接绑定宿主机目录：

```text
./server/data -> /app/data
```

Linux 主机如果容器无法写入，请执行：

```bash
sudo chown -R 1000:1000 server/data
```

Docker Desktop（macOS/Windows）通常不需要额外处理。

里面包含：

- `mymind.db` SQLite 数据库
- `uploads/` 上传附件
- `outbox/` 开发环境邮件
- `backups/` 备份

备份示例：

```bash
mkdir -p backups
tar czf "backups/mymind-$(date +%F).tar.gz" -C server/data .
```

## 5. 直接使用 Dockerfile

```bash
docker build -t mymind .
docker run -d \
  --name mymind \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -e MYMIND_COOKIE_SECURE=0 \
  --env-file server/.env \
  -v "$PWD/server/data:/app/data" \
  mymind
```

## 6. 更新

```bash
git pull
docker compose build
docker compose up -d
```

数据卷不会因容器重建丢失。
