# 部署与配置

> 架构与代码结构见 [architecture.md](./architecture.md)；数据备份见 [backup.md](./backup.md)。

## 1. 准备服务端配置

直接运行需要 Node.js 24 或更高版本（使用内置 `node:sqlite`）。

```bash
cp config/env.example config/env
chmod 600 config/env
```

编辑 `config/env`，填写 AI 服务商的 key（不想用 AI 就设 `AI_DISABLED=1`）：

```bash
# 默认：任何 OpenAI 兼容服务（默认 base/model 指向 DeepSeek）
AI_API_KEY=...
# AI_MODEL / AI_BASE_URL 有默认值（deepseek-flash / https://api.deepseek.com），
# 不写即使用默认值。
```

支持 **OpenAI 兼容接口** 与 **Anthropic Messages API**，`base URL`、`model`、`api key` 均可配置：

```bash
# 1) OpenAI 官方
AI_API_STYLE=openai
AI_BASE_URL=https://api.openai.com/v1
AI_MODEL=gpt-4o-mini
AI_API_KEY=sk-...

# 2) Anthropic
AI_API_STYLE=anthropic
AI_API_KEY=sk-ant-...
# 默认 https://api.anthropic.com + claude-sonnet-4-5；改模型只需 AI_MODEL=claude-...
# AI_MODEL=claude-sonnet-4-5

# 3) 本地 Ollama（允许 http://，无需 TLS 代理）
AI_API_STYLE=openai
AI_BASE_URL=http://127.0.0.1:11434/v1
AI_MODEL=qwen2.5:7b
AI_API_KEY=ollama

# 4) 任意 OpenAI 兼容网关（one-api / vLLM / LM Studio / 自建代理）
AI_API_STYLE=openai
AI_BASE_URL=http://192.168.1.10:3000/v1
AI_MODEL=...
AI_API_KEY=...
```

规则说明：

- `AI_API_STYLE` 只决定**接口方言**，与谁提供服务无关：DeepSeek、OpenAI、Ollama、vLLM、one-api 等都填 `openai`；只有 Anthropic Messages 协议填 `anthropic`。
- `AI_BASE_URL` 决定**具体 provider**；不存在 `OPENAI_BASE_URL` 这类厂商前缀别名。
- 省略时按 `AI_BASE_URL` 推断：URL 含 `anthropic` → `anthropic`，否则 `openai`。
- API key 统一用 `AI_API_KEY`（`DEEPSEEK_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` 等厂商前缀变量不再读取）；换后端只需换这一个值。
- `AI_MODEL` / `AI_BASE_URL` 省略时按 `AI_API_STYLE` 取默认值，所以切换接口风格不需要改这两项。
- 调用失败（网络/鉴权/超时）会自动回落到内置本地摘要，不会报错给前端。
- `AI_DISABLED=1` 可完全关闭外部调用。

### 配置校验：必选 / 可选

启动时按下面的顺序取值，**宿主机直接运行和容器运行规则完全一致**：

1. **环境变量**（shell `export` / `docker compose environment` / `docker run -e` / `--env-file`）
2. **`config/env`**（只补环境变量没有设置的键）

> 容器部署时 Compose 会先校验 `env_file` 路径，所以 `config/env` 必须存在（`cp config/env.example config/env`，内容可以为空）。
> 直接运行 `node src/server.js` 时文件缺失也正常，缺值按下一步处理。
3. **代码默认值**（仅可选键；必选键仍然缺失就报错退出）

配置文件位置可以用 `NOUSCANVAS_CONFIG_FILE=/abs/path` 覆盖。注意它是**引导变量而不是运行时配置项**（类似 Docker 的 `--env-file`）：只能通过真实环境变量指定，写进配置文件无效；平时不需要设置，只有换路径或测试隔离时才用。
文件存在但读不了/解析失败会直接报错，避免被误判成"必选缺失"。

必选缺失一律启动失败，可选缺失一律走默认值（完整清单、取值关系与本地/线上差异见 [config.md](./config.md)）：

| 配置 | 类型 | 未填写时 |
|---|---|---|
| `AI_API_KEY` | **必选**（AI 未关闭时） | 启动失败 |
| `NOUSCANVAS_SMTP_HOST` + (`NOUSCANVAS_SMTP_FROM` 或 `NOUSCANVAS_SMTP_USER`) | **必选**（生产环境且开启邮箱验证时） | 启动失败 |
| `PORT` / `NOUSCANVAS_SMTP_PORT` | 可选 | `8787` / `587` |
| `AI_API_STYLE` / `AI_BASE_URL` / `AI_MODEL` | 可选 | 按 `AI_BASE_URL` 推断 / provider 默认值 |
| `NOUSCANVAS_DATA_DIR` | 可选 | `server/data`（容器内 `/app/data`） |
| `NOUSCANVAS_COOKIE_SECURE` / `NOUSCANVAS_PUBLIC_URL` | 可选 / **生产必填** | 按 `NODE_ENV` / 只允许回环主机生成链接（开发） |
| `NOUSCANVAS_BEHIND_PROXY` | 可选 | 不信任代理头 |
| `AI_DISABLED` / `NOUSCANVAS_EMAIL_VERIFICATION` | 可选 | `0`（AI 开启）/ 关闭 |
| `NOUSCANVAS_GUEST` / `_GUEST_TTL_HOURS` / `_GUEST_MAX_DOCS` | 可选 | 开启 / `2h` / `3` |
| `NOUSCANVAS_UNVERIFIED_TTL_HOURS` | 可选 | `48`（未验证账号到期删除） |
| `NOUSCANVAS_MAX_SESSIONS_PER_USER` | 可选 | `20`（超出时丢弃最旧的会话） |
| `NOUSCANVAS_ADMIN_EMAILS` | 可选 | 空（无人是管理员；填入后该账号可打开 `/admin` 统计页） |
| `NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET` | 可选 | 未配置则隐藏该第三方登录 |
| 其余 `NOUSCANVAS_SMTP_*` | 可选 | 仅开启邮箱验证时才需要 |

> `NOUSCANVAS_PUBLIC_URL` 在**生产环境必填**：它是验证邮件、OAuth 回调等绝对链接的唯一来源，
> 不配就只能从请求的 `Host` 头推导，而那是调用方可伪造的（Host 头注入）。
> 它只能填**一个**纯 origin（`https://nouscanvas.com`，不带路径/查询/逗号）。
> WebSocket 只看同源：`/ws` 只接受 Origin host 等于请求 `Host` / `X-Forwarded-Host` 的页面
> （或回环）。反代如果改写了 `Host`，必须让 `X-Forwarded-Host` 指向页面域名，否则握手 4403。

报错会一次列出全部问题，并且在创建数据目录、打开数据库之前就退出：

```text
[nouscanvas] configuration error, refusing to start:
  - AI_API_KEY is required while AI is enabled; set AI_API_KEY, or set AI_DISABLED=1 to run without AI
  - PORT="abc" must be an integer between 1 and 65535
  hint: every option, its default and whether it is required are listed in config/env.example
```

生产环境建议同时配置：

```bash
# 对外提供服务必须走 HTTPS：公开地址（生产必填，绝对链接的唯一来源）+ Secure Cookie
NOUSCANVAS_PUBLIC_URL=https://nouscanvas.com
NOUSCANVAS_COOKIE_SECURE=1
# 反向代理终止 TLS 时打开，登录限流才能按真实客户端 IP 计数
NOUSCANVAS_BEHIND_PROXY=1
# WebSocket：确保 nginx 透传 Host（或设置 X-Forwarded-Host 为页面域名），
# 否则 /ws 会因 Origin 与 Host 不一致而 4403（显示未连接）

# 邮箱验证（默认关闭：注册后直接登录、不发邮件）
NOUSCANVAS_EMAIL_VERIFICATION=0
# 设为 1 时注册需点击邮件确认链接，生产环境还必须配置下面的 SMTP
# （NOUSCANVAS_PUBLIC_URL 在生产环境本来就必填，验证链接由它拼接）

# 邮件发送（仅在 NOUSCANVAS_EMAIL_VERIFICATION=1 时需要；不配置则开发环境只写 outbox）
NOUSCANVAS_SMTP_HOST=smtp.example.com
NOUSCANVAS_SMTP_PORT=587
NOUSCANVAS_SMTP_SECURE=0
NOUSCANVAS_SMTP_USER=...
NOUSCANVAS_SMTP_PASS=...
NOUSCANVAS_SMTP_FROM=Nous Canvas <no-reply@nouscanvas.com>
```

> `NOUSCANVAS_COOKIE_SECURE=0` 只适用于本机 `http://127.0.0.1` 调试；配在公网部署上会让会话
> Cookie 以明文在网络上传输。

**不要把 `config/env` 提交到 Git（仓库只跟踪 `config/env.example`）。**

## 2. 构建并启动

镜像架构必须和运行它的机器一致，否则容器启动时会报 `exec format error`。
EC2 常见的 Intel/AMD 实例是 `x86_64`，对应镜像平台 `linux/amd64`；Graviton 实例是
`aarch64`，对应 `linux/arm64`：

```bash
uname -m        # x86_64 → linux/amd64；aarch64 / arm64 → linux/arm64
```

构建机和运行机架构一致时（例如直接在 EC2 上构建），直接：

```bash
docker compose build
docker compose up -d
```

查看日志和健康状态：

```bash
docker compose logs -f --tail=100
curl http://127.0.0.1:8787/api/health   # 存活：进程是否在响应
curl http://127.0.0.1:8787/api/ready    # 就绪：DB/磁盘/静态资源，异常返回 503 + checks
```

> `docker-compose.yml` 示例映射是 `8787:8787`（监听所有网卡）。放到 nginx / Caddy 反向代理
> 后面时，改成 `127.0.0.1:8787:8787`，只允许本机代理访问，公网不要直接暴露 8787。

### 2.1 构建 linux/amd64 镜像（Apple Silicon 构建、EC2 x86_64 运行）

在 arm64 的 Mac（Apple Silicon）上直接 `docker compose build` 得到的是 `linux/arm64`
镜像，拿到 x86_64 EC2 上无法运行，必须显式指定 `--platform linux/amd64`。

**方式 A：构建并推送到镜像仓库（推荐）**

```bash
docker login                                     # Docker Hub / AWS ECR / 私有 registry

docker buildx build \
  --platform linux/amd64 \
  -t <registry>/nouscanvas:latest \
  --push .

docker buildx imagetools inspect <registry>/nouscanvas:latest   # 确认是 linux/amd64
```

EC2 上只需要 `docker-compose.yml` 和 `config/env`，把 compose 里的 `image` 换成仓库地址
（不需要 `build:` 和源码）：

```yaml
services:
  nouscanvas:
    image: <registry>/nouscanvas:latest
```

```bash
docker compose pull
docker compose up -d
```

**方式 B：不经过 registry，导出 tar 再 scp**

```bash
docker buildx build --platform linux/amd64 -t nouscanvas:latest --load .
docker save nouscanvas:latest | gzip > nouscanvas-amd64.tar.gz
scp nouscanvas-amd64.tar.gz ec2-user@<ec2-ip>:/tmp/

# EC2 上：
gunzip -c /tmp/nouscanvas-amd64.tar.gz | docker load
docker compose up -d
```

**方式 C：用 Compose 直接交叉构建**

```bash
DOCKER_DEFAULT_PLATFORM=linux/amd64 docker compose build
docker compose up -d
```

也可以在 `docker-compose.yml` 中固定平台：

```yaml
services:
  nouscanvas:
    image: nouscanvas:latest
    platform: linux/amd64
```

**验证镜像架构**

```bash
docker image inspect nouscanvas:latest -f '{{.Os}}/{{.Architecture}}'
# 期望：linux/amd64
```

> - Docker Desktop 自带 QEMU/binfmt，首次 `--platform` 构建会自动准备模拟环境；
>   原生 Linux 宿主机可执行 `docker run --privileged --rm tonistiigi/binfmt --install amd64`。
> - 交叉构建时 `npm ci` 走模拟会明显变慢，但只影响构建阶段，镜像运行性能不受影响。
> - 也可以直接确认镜像内的架构：
>   `docker run --rm --entrypoint sh nouscanvas:latest -c uname -m`（应输出 `x86_64`）。

### 首次部署：`data` 目录为空也可以

`server/data` 为空、甚至不存在都支持，服务启动时会自动完成初始化：

- 创建 `nouscanvas.db` 及全部表结构
- 创建 `uploads/`（图片）
- 第一个注册的账号会自动创建默认文档「My Nous」
- 空库不需要任何迁移；第一个注册账号会自动创建默认文档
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
  - nouscanvas-data:/app/data
# 并在文件末尾声明：
volumes:
  nouscanvas-data:
```

macOS / Docker Desktop 的绑定挂载会自动映射权限，通常无需额外处理（本机已实测空目录可直接启动）。

## 3. 使用 HTTPS 反向代理

生产环境需要 HTTPS，否则登录 Cookie 不应以明文传输。设置：

```bash
NOUSCANVAS_PUBLIC_URL=https://nouscanvas.com
NOUSCANVAS_COOKIE_SECURE=1
```

显式写 `NOUSCANVAS_COOKIE_SECURE=1` 最稳妥。不写时服务端会按请求协议自动判断：
`X-Forwarded-Proto: https` 就加 `Secure`，可信代理报告 `http` 就不加；该判断依赖
`NOUSCANVAS_BEHIND_PROXY=1`，否则应用看不到代理转发的协议，仍按 `NODE_ENV` 兜底。

Caddy 示例：

```caddyfile
nouscanvas.com {
    reverse_proxy 127.0.0.1:8787
}
```

Nginx 完整示例（规范域名 `https://nouscanvas.com`，`www` 301 过来；若想用 www 作为规范域名，把两处域名对调并同步 `NOUSCANVAS_PUBLIC_URL`）：

```nginx
# /etc/nginx/conf.d/nouscanvas.conf
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

# 兜底：解析到本机、但 Host 不属于本站的请求直接断开（证书需覆盖自己的域名）
server {
    listen 443 ssl default_server;
    server_name _;

    ssl_certificate     /etc/letsencrypt/live/nouscanvas.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nouscanvas.com/privkey.pem;
    # 不依赖 certbot 生成的 options-ssl-nginx.conf，方便 certonly/webroot 部署
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    return 444;
}

# www -> 裸域（同一张证书需包含 www）
server {
    listen 443 ssl;
    server_name www.nouscanvas.com;

    ssl_certificate     /etc/letsencrypt/live/nouscanvas.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nouscanvas.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    return 301 https://nouscanvas.com$request_uri;
}

# 主站
server {
    listen 443 ssl;            # nginx >= 1.25.1
    # listen 443 ssl http2;    # nginx < 1.25.1 时改用这一行（新版会提示 deprecated）
    # http2 on;                # nginx >= 1.25.1 想显式开启 HTTP/2 时加这一行
    server_name nouscanvas.com;

    ssl_certificate     /etc/letsencrypt/live/nouscanvas.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/nouscanvas.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_prefer_server_ciphers off;
    ssl_session_cache shared:SSL:10m;
    ssl_session_timeout 1d;
    ssl_session_tickets off;

    # 服务端 bodyLimit 是 20MB（图片/文档上传），这里要 ≥ 20m
    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;

        # Host / X-Forwarded-Host 必须让应用看到页面使用的域名，否则 /ws 的
        # 同源检查会失败（4403、界面显示未连接）。$http_host 在非 443 端口时保留端口。
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $http_host;

        # 实时协作 WebSocket，必须转发 Upgrade/Connection
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        proxy_connect_timeout 10s;
        # 长连接不要被默认的 60s 掐断（应用每 30s 发一次 ping）
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}

# 80：ACME challenge + 跳转（certbot certonly --webroot -w /var/www/certbot）
server {
    listen 80;
    server_name nouscanvas.com www.nouscanvas.com;

    # certbot webroot 会把验证文件写到这里
    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type text/plain;
        try_files $uri =404;
    }

    # 除 ACME 外的请求统一跳规范域名。放在 location 里，避免 server 级 return
    # 抢在 location 匹配之前执行、把 ACME 请求也跳走。
    location / {
        return 301 https://nouscanvas.com$request_uri;
    }
}

# 80 兜底
server {
    listen 80 default_server;
    server_name _;
    return 444;
}
```

要点：

- 应用侧的 `/ws` 只接受"同源"（Origin host == 请求 `Host` / `X-Forwarded-Host`）或回环，所以上面两条 `Host` / `X-Forwarded-Host` 不能省；如果代理改写了 `Host`，务必让 `X-Forwarded-Host` 指向页面实际域名。
- 会话 cookie 是 host-only：`www` 和裸域是两套登录，建议像示例一样把 `www` 301 到规范域名。
- 应用在 `X-Forwarded-Proto: https` 时会自己发送 HSTS，无需在 nginx 重复 `add_header`。
- `certbot` 续期前确认证书覆盖 `www`：`openssl x509 -in /etc/letsencrypt/live/nouscanvas.com/fullchain.pem -noout -text | grep -A1 'Subject Alternative Name'`。
- 续期改用 webroot，**不再使用 `certbot --nginx`**（避免它反复改写本文件）：

  ```bash
  sudo mkdir -p /var/www/certbot
  sudo certbot certonly --webroot -w /var/www/certbot --cert-name nouscanvas.com \
    -d nouscanvas.com -d www.nouscanvas.com \
    --deploy-hook "systemctl reload nginx"
  sudo certbot renew --dry-run
  ```

  已有证书时 `certonly --cert-name` 会复用同一个 lineage 并切换认证方式；不要反复 `--force-renewal`（Let's Encrypt 有每周重复签发上限）。

WebSocket 用于实时协作，必须保留 `Upgrade` / `Connection` 头。

### 3.1 首次申请证书（先只跑 HTTP，让 Certbot 接管）

`certbot --nginx` 会自己往配置里写 `listen 443 ssl`、证书路径和 80→443 跳转，所以首次可以先部署一个**不含任何证书内容**的 HTTP 配置：

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    server_name nouscanvas.com www.nouscanvas.com;

    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $http_host;
        proxy_set_header Upgrade    $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_connect_timeout 10s;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx     # 首次部署
# 如果要从零重来（可选；注意 Let's Encrypt 每周重复签发上限）：
# sudo certbot delete --cert-name nouscanvas.com
sudo certbot --nginx -d nouscanvas.com -d www.nouscanvas.com \
  --redirect -m you@example.com --agree-tos --no-eff-email
sudo certbot renew --dry-run
```

Certbot 完成后配置文件里会出现它管理的 443 与跳转块；之后续期用系统定时器里的 `certbot renew` 即可。若之后想把 `www` 301 到裸域，再单独加一个 443 的 `www` server 块（参考上一节）。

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

- `nouscanvas.db` SQLite 数据库（文档、账号、版本）
- `uploads/` 帖子图片（含对账移出的 `orphans/`）
- `outbox/` 开发环境邮件（未配置 SMTP 时）

备份默认写到 `server/backups/`，使用一致性快照与校验，不要直接 `cp` 数据库；完整流程见 [backup.md](./backup.md)。

## 5. 直接使用 Dockerfile

Linux 宿主机（EC2）上先让数据目录可被容器内的 `node` 用户（uid 1000）写入：

```bash
mkdir -p server/data
sudo chown -R 1000:1000 server/data
sudo chmod -R u+rwX server/data
```

```bash
# 在 x86_64 EC2 上直接构建：镜像架构自动等于宿主机 → linux/amd64
docker build -t nouscanvas:latest .

# 在 Apple Silicon 上为 x86_64 EC2 交叉构建
docker buildx build --platform linux/amd64 -t nouscanvas:latest --load .

docker run -d \
  --name nouscanvas \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  --env-file config/env \
  -v "$PWD/server/data:/app/data" \
  nouscanvas:latest
```

> 只在 `127.0.0.1` 上监听，HTTPS 由前面的反向代理负责；本机没有 HTTPS 时需要临时
> `-e NOUSCANVAS_COOKIE_SECURE=0`，不要把它带进公网部署。

## 6. 更新

在 EC2（x86_64）上直接构建：

```bash
git pull
docker compose build --pull
docker compose up -d
```

在 Apple Silicon 上构建并推送 `linux/amd64` 镜像，然后在 EC2 上拉取：

```bash
git pull
docker buildx build --platform linux/amd64 -t <registry>/nouscanvas:latest --push .

# EC2 上
docker compose pull
docker compose up -d
```

更新后确认服务正常：

```bash
curl -s http://127.0.0.1:8787/api/health
curl -s http://127.0.0.1:8787/api/ready    # 503 时看 checks，失败原因在容器日志
docker compose logs -f --tail=100
```

数据卷不会因容器重建丢失。
