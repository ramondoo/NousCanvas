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

配置文件位置可以用 `NOUSCANVAS_CONFIG_FILE=/abs/path` 覆盖 —— 它只能用环境变量指定（不能写在文件里）。
文件存在但读不了/解析失败会直接报错，避免被误判成"必选缺失"。

必选缺失一律启动失败，可选缺失一律走默认值：

| 配置 | 类型 | 未填写时 |
|---|---|---|
| `AI_API_KEY` | **必选**（AI 未关闭时） | 启动失败 |
| `NOUSCANVAS_SMTP_HOST` + (`NOUSCANVAS_SMTP_FROM` 或 `NOUSCANVAS_SMTP_USER`) | **必选**（生产环境且开启邮箱验证时） | 启动失败 |
| `PORT` / `NOUSCANVAS_SMTP_PORT` | 可选 | `8787` / `587` |
| `AI_API_STYLE` / `AI_BASE_URL` / `AI_MODEL` | 可选 | 按 `AI_BASE_URL` 推断 / provider 默认值 |
| `NOUSCANVAS_DATA_DIR` | 可选 | `server/data`（容器内 `/app/data`） |
| `NOUSCANVAS_COOKIE_SECURE` / `NOUSCANVAS_PUBLIC_URL` | 可选 | 按 `NODE_ENV` / 仅信任回环主机 |
| `NOUSCANVAS_ALLOWED_HOSTS` / `NOUSCANVAS_TRUST_PROXY` | 可选 | 仅 `localhost`/`127.0.0.1` / 不信任代理头 |
| `AI_DISABLED` / `NOUSCANVAS_EMAIL_VERIFICATION` | 可选 | `0`（AI 开启）/ 关闭 |
| `NOUSCANVAS_GUEST` / `_GUEST_TTL_HOURS` / `_GUEST_MAX_DOCS` | 可选 | 开启 / `2h` / `3` |
| `NOUSCANVAS_UNVERIFIED_TTL_HOURS` | 可选 | `48`（未验证账号到期删除） |
| `NOUSCANVAS_MAX_SESSIONS_PER_USER` | 可选 | `20`（超出时丢弃最旧的会话） |
| `NOUSCANVAS_ADMIN_EMAILS` | 可选 | 空（无人是管理员；填入后该账号可打开 `/admin` 统计页） |
| `NOUSCANVAS_OAUTH_<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET` | 可选 | 未配置则隐藏该第三方登录 |
| 其余 `NOUSCANVAS_SMTP_*` | 可选 | 仅开启邮箱验证时才需要 |

> `NOUSCANVAS_PUBLIC_URL` 是必选条件项：生产环境开启邮箱验证时必须提供它（或 `NOUSCANVAS_ALLOWED_HOSTS`），
> 否则验证链接的主机名会来自请求的 `Host` 头，可被伪造。

报错会一次列出全部问题，并且在创建数据目录、打开数据库之前就退出：

```text
[nouscanvas] configuration error, refusing to start:
  - AI_API_KEY is required while AI is enabled; set AI_API_KEY, or set AI_DISABLED=1 to run without AI
  - PORT="abc" must be an integer between 1 and 65535
  hint: every option, its default and whether it is required are listed in config/env.example
```

生产环境建议同时配置：

```bash
# 对外提供服务必须走 HTTPS：Secure Cookie + 公开地址 + 真实客户端 IP
NOUSCANVAS_PUBLIC_URL=https://nouscanvas.com
NOUSCANVAS_COOKIE_SECURE=1
# 反向代理终止 TLS 时打开，登录限流才能按真实客户端 IP 计数
NOUSCANVAS_TRUST_PROXY=1
# 如果还有别的入口域名（例如内网地址），显式列出来；不列就只信任
# NOUSCANVAS_PUBLIC_URL 里的主机与回环地址
# NOUSCANVAS_ALLOWED_HOSTS=mind.lan,192.168.1.20:8787

# 邮箱验证（默认关闭：注册后直接登录、不发邮件）
NOUSCANVAS_EMAIL_VERIFICATION=0
# 设为 1 时注册需点击邮件确认链接，生产环境必须同时配置下面的 SMTP，
# 并且必须提供 NOUSCANVAS_PUBLIC_URL（否则验证链接的域名来自请求 Host 头）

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

Caddy 示例：

```caddyfile
nouscanvas.com {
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
    # Needed for NOUSCANVAS_TRUST_PROXY=1 (login rate limiting per real client IP).
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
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
