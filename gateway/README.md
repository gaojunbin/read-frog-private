# ReadFrog 私有账号网关 v2

一个独立的 Node.js 24 服务和一个 SQLite 卷。[桌面版 Chrome 和 Safari 扩展](../safari/readmes/README.zh-CN.md)登录后，从这里取得账号权限、可用模型和用量，调用服务器上的 AI，自动同步配置、翻译历史、术语和 Chat。笔记库、闪卡、复习进度和生词设置也按账号保存。网关使用公开接口定义，账号和权限由部署者管理。

## 首次部署到 Ubuntu

宿主机需要 Docker Engine、Docker Compose v2 和 Git。构建时会拉取 Node 镜像和锁定的 npm 依赖。网关可以独立构建。[Docker 安装说明](https://docs.docker.com/engine/install/ubuntu/)

在 `read-frog-private` 仓库根目录进入 `gateway`。以下 Compose 命令都在这个目录执行。使用独立 Git 包时，可先运行 `git clone read-frog-gateway.bundle read-frog-gateway` 并进入克隆目录。已有数据的用户请先看下文的升级步骤。

```sh
umask 077
cp -n .env.example .env
chmod 600 .env
nano .env
```

填入自己的 OpenAI 兼容服务配置。下例中的地址和模型名仅用于说明。地址要包含供应商要求的版本路径，网关会追加 `/chat/completions`。本机免密模型可将密钥留空。容器中的 `127.0.0.1` 指向容器自身。

```dotenv
AI_PROVIDER=My AI
AI_BASE_URL=https://ai.example.com/v1
AI_MODELS=your-fast-model,your-quality-model
AI_API_KEY='replace-with-your-provider-key'
AI_DAILY_LIMIT=500
AI_SUPPORTS_TOOLS=true
AI_SUPPORTS_JSON_SCHEMA=false
DEFAULT_PLAN=ultra
ALLOW_REGISTRATION=first
REGISTRATION_EMAILS=owner@example.com
```

将邮箱换成自己的。只自用时建议先在受控网络里注册，之后设 `ALLOW_REGISTRATION=false`。邮箱密码注册仅把邮箱用作登录名，网关没有邮件验证或找回密码服务。使用 Google 登录时网关会检查 Google 已验证的邮箱。服务商可按自己的规则对请求计费。

保存配置后，启动和更新都使用同一条 Compose 命令。修改环境变量也要重新执行 `up`，单独 `restart` 会沿用旧环境。

```sh
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8787/healthz
```

预期返回 `{"status":"ok","protocol":2,"version":2}`。健康检查覆盖网关和数据库。登录扩展后在「账号与用量」核对模型名称，再翻译一段英文，可同时验证服务商和额度。

## 使用 Nginx Proxy Manager

1. 将二级域名的 DNS 记录指向 NPM。网关默认绑定宿主机 `127.0.0.1:8787`。
2. 同一台 Docker 主机上，运行 `docker network ls` 找到 NPM 容器所在的用户自定义网络。将以下两行加入 `.env`，替换网络名，然后重新执行启动命令。网关通过共享网络的固定别名提供服务。

```dotenv
COMPOSE_FILE=compose.yaml:compose.npm.yaml
NPM_NETWORK=nginx-proxy-manager_default
```

3. 在 NPM 的 Hosts → Proxy Hosts → Add Proxy Host 中填写域名，例如 `frog.example.com`。Scheme 选 `http`，Forward Hostname 填 `read-frog-gateway`，Forward Port 填 `8787`。跨主机部署时可省略上面的网络设置，将 `BIND_ADDRESS` 设为网关内网 IP，在 NPM 填这个 IP 和 `PORT`，只允许反代主机访问。
4. 在 Advanced 粘贴以下配置。SSL 选申请证书并启用 Force SSL。代理要保留 Authorization 请求头，网关路径从根目录开始。

```nginx
client_max_body_size 64m;
proxy_buffering off;
proxy_read_timeout 200s;
proxy_send_timeout 200s;
```

5. 在远端运行 `curl -fsS https://frog.example.com/healthz`。在浏览器中允许扩展访问网关和待翻译网站。打开「账号与用量」，填 HTTPS 根域名、邮箱和任意非空密码，首次点「注册」。回环地址可用 HTTP。登录、注册和确认绑定的 JSON 请求体上限为 1 MiB。
6. 看到上次同步时间后，在其他设备或浏览器使用相同的地址和账号登录。若希望安装时自动填入域名，在 `safari` 目录执行 `WXT_GATEWAY_URL=https://frog.example.com pnpm package:chrome` 或 `WXT_GATEWAY_URL=https://frog.example.com pnpm package:safari`。服务商密钥只填在网关的 `.env`。

## 可选的 Google 登录

1. 在 [Google Auth Platform](https://console.cloud.google.com/auth/overview) 选择项目，配置品牌信息和受众。外部应用处于测试阶段时，将要使用的 Google 账号加入测试用户。
2. 到「客户端」创建 **Web 应用** 类型的 OAuth 客户端。将已获授权的重定向 URI 设为 `https://frog.example.com/api/identity/google/callback`，替换为你的网关域名。路径、端口和协议必须完全一致。网关使用 `openid email`。
3. 在服务器用 `openssl rand -hex 32` 生成一次 64 位十六进制密钥。将以下四项一起填入网关 `.env`，替换示例值。四项全部留空时关闭 Google 登录，配置不完整会阻止启动。

```dotenv
GOOGLE_ORIGIN=https://frog.example.com
GOOGLE_CLIENT_ID=从客户端复制的ID
GOOGLE_CLIENT_SECRET='从客户端复制的密钥'
GOOGLE_SYNC_KEY=上一步生成的64位十六进制密钥
```

4. 运行 `docker compose up -d --build --wait`。用 `curl -fsS https://frog.example.com/api/identity/google/status` 确认 `enabled` 为 `true` 且 `origin` 与扩展中填写的地址一致。保留反向代理的查询参数和 Cookie，避免在访问日志里记录授权回调的查询参数。
5. Chrome 和 Safari 共用同一个 Google 回调地址。在「账号与用量」操作。授权时保留设置标签页，Google 返回后若看到完成提示，切回原标签页。授权超过五分钟或中途重启网关时，请重新开始。

- **已有账号**先用原邮箱和密码登录，点「绑定 Google 账号」，选择 Google 身份，核对邮箱后用原网关密码确认。绑定可在关闭注册后进行。两个邮箱可以不同。即使邮箱相同，也需要这次主动绑定。每个账号只能绑定一个 Google 身份。之后可用密码或 Google 登录同一账号。
- **新账号**只填网关地址，点「使用 Google 登录」。初次登录按 `ALLOW_REGISTRATION` 和 `REGISTRATION_EMAILS` 自动注册，后续通过 Google 的稳定账号标识登录。这类账号使用 Google 重新登录，未设置本地密码。
- **换机和备份**。绑定时网关用当前密码取回已有同步密钥，纯 Google 账号使用随机同步密钥。网关用 `GOOGLE_SYNC_KEY` 加密保存这些同步密钥。Google 登录时扩展通过 HTTPS 取回密钥并导入为不可导出的本机密钥。持有数据库和 `GOOGLE_SYNC_KEY` 的人可以解密这些账号的同步快照。将该密钥与数据卷分开备份，迁移或重建时沿用原值。丢失密钥会使原有 Google 登录无法恢复快照，绑定过的密码账号仍可用当前密码恢复。

## 修改密码与头像

先把网关和各台设备的扩展更新到 1.70.0 配套版本或更高。在各设备完成同步后，到「账号与用量 → 修改密码」输入当前密码和两次新密码。当前浏览器继续登录，其他浏览器需要重新登录。修改后使用密码登录需要支持密钥解封的新版扩展，旧版会收到 HTTP 426。只用 Google 注册的账号通过 Google 管理登录凭据。

改密时，网关用新密码派生的密钥加密保存原同步密钥，旧快照、头像和 Google 绑定继续使用同一把同步密钥。已关闭注册的账号也能改密。改密请求包含新旧两个密码，JSON 上限为 2 MiB，新密码须能放进 1 MiB 的登录请求。

在同一页点「更换头像」选择不超过 5 MB 的 JPEG、PNG 或 WebP。扩展在本机居中裁剪为 192 × 192 像素的 JPEG 并加密。网关只存储该账号的头像密文。其他设备下次读取账号资料时会更新头像。点「移除头像」可恢复默认显示。

## 账号、模型与额度

| 设置 | 默认值和含义 |
| --- | --- |
| `ALLOW_REGISTRATION` | `first` 仅在数据库里没有账号时可注册，`true` 开放多人，`false` 关闭注册。 |
| `REGISTRATION_EMAILS` | 留空允许任意登录名注册。填写逗号分隔的邮箱后，注册还要匹配名单。已有账号可继续登录。 |
| `SESSION_DAYS` | 默认 30 天，可设 1 至 365。已登录浏览器数量不限。会话到期自动失效，也可在设备列表远程退出。 |
| `TRUST_PROXY` | 默认 `false`。只有在可信代理覆盖 X-Real-IP 且网关仅允许该代理连接时才开启。用于注册、登录限流。 |
| `DEFAULT_PLAN` | 默认 `ultra`。扩展显示的「基础」「标准」「高级」分别对应 `free`、`pro`、`ultra` 三个接口标识。网关将默认等级用于所有没有单独指定等级的账号。 |
| `AI_MODELS`、`AI_MODEL` | 标准和高级账号可用。优先读取逗号分隔的 `AI_MODELS`，留空时读取旧版单模型 `AI_MODEL`。两个都留空且未配置高级模型时关闭托管 AI。 |
| `AI_ADVANCED_MODELS`、`AI_ADVANCED_MODEL` | 选填。仅高级账号可用，需要先设置标准模型。列表优先于单模型。可独立设置 `AI_ADVANCED_PROVIDER`、`AI_ADVANCED_BASE_URL` 和 `AI_ADVANCED_API_KEY`。仅当地址相同时才沿用标准模型的密钥。 |
| `AI_DAILY_LIMIT` | 每个账号按 UTC 日计算，0 表示不限。AI 请求、网关朗读和搜索共用次数。翻译长网页可能触发多次调用。 |
| `AI_MAX_OUTPUT_TOKENS` | 每次输出上限，默认 4096。 |
| `AI_SUPPORTS_TOOLS`、`AI_SUPPORTS_IMAGES` | 分别默认 `true`、`false`。根据模型是否支持工具和图片设置。 |
| `AI_SUPPORTS_JSON_SCHEMA` | 默认 `false`，结构化操作使用 JSON 对象。供应商支持严格的 JSON Schema 时设为 `true`，可约束笔记建议及自定义操作的字段。两档模型共用这些能力开关。 |

### 同一组 API Key 和 Base URL 配置多个模型

保留原来的 `AI_PROVIDER`、`AI_BASE_URL` 和 `AI_API_KEY`。例如，供应商允许使用以下三个模型，且希望第三个仅供高级账号使用，可以在 `.env` 中填写：

```dotenv
AI_MODELS=gpt-4.1-mini,gpt-4.1
AI_ADVANCED_MODELS=o3-mini
```

每个名称要与供应商接受的模型 ID 一致。同一列表内的名称须唯一，避免留空项或末尾逗号。要让三个模型都对标准账号开放，可全部写进 `AI_MODELS` 并清空两个高级模型配置。服务商密钥由网关保管。

运行 `docker compose up -d --build --wait`，在扩展点「立即同步」。首次接入时各功能默认使用标准列表第一项。可在「API 提供商」为网页、划词、输入框、字幕、Chat 和工具分别指定模型。重新排序保留已选模型，移除已选模型时会优先回退到同档首项，再回退到标准首项。完整弹窗的「提供商」可以修改各项选择，超简洁模式只修改网页翻译模型。

### 管理账号权限

基础账号可同步和使用笔记复习。标准和高级账号还可使用难词标记和已配置的可选服务。管理员可对已注册账号单独授权，时间用带时区的未来日期，过期自动降到基础等级。最后一条命令撤销单独配置，重新跟随默认等级。改完后在扩展点「立即同步」刷新。

```sh
docker compose exec -T gateway node src/plan.js reader@example.com pro
docker compose exec -T gateway node src/plan.js reader@example.com ultra 2030-01-01T00:00:00Z
docker compose exec -T gateway node src/plan.js reader@example.com default
```

### 可选服务

- **朗读**。设置 `SPEECH_MODEL`、`SPEECH_BASE_URL`、`SPEECH_API_KEY` 和 `SPEECH_VOICE`。默认音色为 `alloy`，接口为 OpenAI 兼容的 `POST /audio/speech`，返回 MP3。地址和密钥可沿用同一标准服务。
- **Chat 联网搜索**。将 `SEARXNG_URL` 指向启用了 JSON 输出的 SearXNG 根地址，模型需要支持工具调用。
- **无字幕视频转写**。配置 `TRANSCRIPT_API_KEY` 或 `TRANSCRIPT_BASE_URL`，默认请求 Supadata 的 `https://api.supadata.ai/v1`。支持 YouTube 和 X 的视频链接，按账号计时，`TRANSCRIPT_DAILY_MINUTES` 默认 60。
- 上述配置留空时，相应私有服务关闭。普通网页翻译和已有字幕翻译可单独使用。AI 密钥、语音密钥和转写密钥仅供服务器调用上游。

## 从上一版同步网关升级

**已部署 v2** 的用户先同步并备份卷，沿用原 Compose 项目名、数据卷和 `.env`。更新网关代码后执行 `docker compose up -d --build --wait`，再更新各台设备的扩展。首次启动会自动补齐 Google 绑定表、密码密钥和头像字段。核对原账号的数据后再修改密码。未启用 Google 时，四项 Google 配置可以全部留空。

**从 v1 升级**请按以下步骤操作。

1. 各设备先用旧版执行一次同步，再关闭旧扩展。记录原 Compose 项目名、卷名和域名。按下一节备份卷并另存原部署配置。
2. 在新目录克隆 v2，沿用原 `.env` 的网络和会话设置，按示例补上模型和注册策略。旧版的 `ALLOW_REGISTRATION=true` 会继续开放多人注册。若原部署自定义了项目名，继续使用原来的 `-p` 参数。默认项目为 `read-frog-gateway`，默认卷为 `read-frog-gateway_data`。
3. 停止旧服务，用同一卷启动 v2。首次启动会升级数据库，保留原账号、会话及已有密文。每个卷只运行一个网关实例。确认健康检查为协议 2。旧版 `/v1/*` 接口已移除，请一起升级所有设备。
4. 在新版「账号与用量」使用原域名、原账号和原密码。先在保有原配置的设备同步。新版会重新写入去除服务商密钥、认证请求头和自定义提供商选项的配置。原来仅保存在旧密文中的密钥请先在服务商处确认。已有旧备份仍含旧版密文。
5. 翻译、聊天可直接使用网关模型。第二台设备登录后核对历史、术语和聊天。若要回退，使用旧版本和升级前的独立备份卷。

## 数据与运维

- `/data/gateway.sqlite` 和 WAL 存在命名卷。用户密码以随机盐和 scrypt 验证值保存。每台设备使用独立会话，数据库保存令牌摘要。身份验证走 HTTPS。
- 首次设置密码时，插件由密码和账号 ID 经 PBKDF2-SHA256（600,000 次）派生 AES-256-GCM 同步密钥。改密后由当前密码派生解封密钥，再取回原同步密钥。配置、最近 500 条翻译历史、Chat 及图片、术语表以加密快照保存。压缩加密后按 Base64 大小分别限制为 4、8、32、12 MiB。仅使用密码的账号遗失密码后，数据库备份本身无法解密这些内容。Google 账号的恢复方式见上文。
- 网关按账号存储可供查询的笔记、复习、词汇、字幕任务及用量。这些表没有快照层加密。AI、语音、搜索及转写按启用的功能处理提交内容并转发给所配置的服务。请保护服务器、卷和备份。
- `docker compose ps` 查看健康状态，`docker compose logs --tail 100 gateway` 查看日志，`docker compose restart gateway` 重启。更新代码后运行 `docker compose up -d --build --wait`。Git 包克隆的 origin 指向本地文件，后续可改成自己的 Git 远端。

冷备份时在项目目录执行以下命令。请将备份文件与 `.env` 分开妥善保管。备份失败也应先重新启动服务。

```sh
umask 077
backup="../read-frog-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
docker compose stop gateway
docker compose run --rm --no-deps -T gateway tar -C /data -czf - . > "$backup" < /dev/null
docker compose up -d --wait
tar -tzf "$backup"
```

恢复演练使用相同版本、空的新项目卷和临时端口。先把下面的备份路径换成实际文件名。在子 shell 中执行，避免修改原项目配置。确认健康后使用原账号检查数据。若要正式切换，先停止原网关，再将恢复项目按正式端口和 NPM 网络启动，继续沿用恢复项目名。

```sh
(
  set -eu
  export COMPOSE_FILE=compose.yaml COMPOSE_PROJECT_NAME=read-frog-restore
  export BIND_ADDRESS=127.0.0.1 PORT=8794
  docker compose build gateway
  docker compose run --rm --no-deps -T gateway tar -C /data -xzf - < ../read-frog-backup.tar.gz
  docker compose up -d --wait
  curl -fsS http://127.0.0.1:8794/healthz
)
```

## 开发与接口

使用 Node.js 24 或更高版本运行 `npm ci`、`npm test`。直接运行时用 `ALLOW_REGISTRATION=first npm start`，默认数据目录为 `./data`。Docker 部署通过 Compose 注入环境变量。

- `/api/identity/*` 提供邮箱注册、登录、会话、设备列表和退出。`/api/identity/google/*` 负责可选的 Google 授权、注册登录和绑定。
- `/api/account/snapshot` 通过 GET 获取变化、PUT 原子提交。遇到版本冲突返回 409，插件会重新合并，必要时提示选择本机或云端。
- `/api/rpc/*` 使用公开的 ReadFrog oRPC 契约，提供用量、托管 AI、笔记库、基础闪卡、FSRS 复习、学习统计、词汇和可选服务。词频数据的来源及许可见 [词频表说明](src/ranks/NOTICE.md)。
