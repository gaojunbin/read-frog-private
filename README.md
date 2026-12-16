# ReadFrog 自建同步网关

在 Ubuntu 上用 Docker Compose v2 运行一个 Node.js 24 服务和一个 SQLite 持久卷，适用于单机部署。网关负责注册、验证登录、管理每台设备的会话，按账号保存加密的配置和历史。插件仍然直接调用用户配置的 AI 服务。

## 部署

安装 [Docker Engine 和 Compose 插件](https://docs.docker.com/engine/install/ubuntu/)。取得这个独立仓库后，在仓库根目录执行下面的命令。离线交付时可先用 `git clone read-frog-gateway.bundle read-frog-gateway` 克隆，再进入目录。

```sh
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:8787/healthz
```

健康检查返回 `{"status":"ok","protocol":1}`。默认仅绑定宿主机回环地址。可按需复制 `.env.example` 为 `.env`，修改后重新执行启动命令。

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| BIND_ADDRESS | 127.0.0.1 | 宿主机监听 IP |
| PORT | 8787 | 宿主机端口 |
| ALLOW_REGISTRATION | true | 设为 false 后仅允许已有账号登录 |
| SESSION_DAYS | 30 | 每次登录的会话有效天数，1 到 365 |
| TRUST_PROXY | false | 仅当请求由受信任的代理转发且其覆盖 X-Real-IP 时才启用 |
| NPM_NETWORK | 无 | 与 Nginx Proxy Manager 共用的 Docker 网络名 |

## Nginx Proxy Manager

1. 把二级域名（例如 `sync.example.com`）的 DNS 解析到 Nginx Proxy Manager 所在的服务器。
2. NPM 和网关在同一台 Docker 主机时，用 `docker network ls` 查出 NPM 的网络名。在 `.env` 填入 `NPM_NETWORK=你的网络名` 并加入 `COMPOSE_FILE=compose.yaml:compose.npm.yaml`。执行 `docker compose up -d --build --wait`，NPM 容器就能用 `read-frog-gateway` 访问网关。
3. 在 NPM 的 Hosts → Proxy Hosts → Add Proxy Host 填域名，Scheme 选 `http`，Forward Hostname 填 `read-frog-gateway`，Forward Port 填 `8787`。若 NPM 在另一台服务器上，可把网关的 BIND_ADDRESS 设为内网 IP，填该 IP 和宿主机端口，并仅向 NPM 开放。
4. 在 Advanced 填入以下设置。SSL 选申请证书并开启 Force SSL，保存后从外部验证 `https://sync.example.com/healthz`。

```nginx
client_max_body_size 64m;
proxy_read_timeout 120s;
proxy_send_timeout 120s;
```

5. 在插件的设置 → 偏好设置 → 配置管理 → 自建云同步填 `https://sync.example.com`，首次注册时使用 10 到 256 个字符的密码。第二台设备填写同一地址并登录。仅本机测试可使用 `http://127.0.0.1:8787` 或 `http://localhost:8787`。Safari 提示网站访问权限时允许访问网关和待翻译的网站。

## 数据与运行维护

- SQLite 文件和 WAL 都在 `/data`，由 Compose 命名卷 `read-frog-gateway_data` 保存。相同卷只运行一个网关实例。使用 `docker compose logs --tail 100 gateway` 检查服务，用 `docker compose restart gateway` 重启。升级前备份，再运行 `git pull --ff-only` 和 `docker compose up -d --build --wait`。删除卷会删除全部账号和数据。
- 账号表保存邮箱、随机 ID、创建时间、最近登录时间和随机盐加 scrypt 验证值。会话表仅存令牌摘要与时间，每台设备独立登录和退出。限流按 IP 和邮箱生效。网关通过 HTTPS 接收登录密码用于验证，须使用自己信任的服务器。注册默认开放，可在注册完成后关闭。
- 插件使用账号 ID 作盐，从密码通过 PBKDF2-SHA256（600,000 次）派生 AES-256-GCM 密钥。每次写入生成随机 IV，认证数据绑定账号、文档类型和版本。密钥留在设备。请妥善保管密码，密码遗失后仅凭数据库备份无法解密历史数据。
- 每个账号有一个递增版本。一次写入可以原子更新多个文档。配置含 AI 服务密钥和请求头，另有翻译历史、聊天及图片、术语表。各文档压缩、加密并转为 Base64 后分别上限 4、8、32、12 MiB。冲突返回 HTTP 409，插件重新读取变化并合并。
- 将备份保存在仅管理员可读的位置。以下命令在停机期间生成一致的冷备份。恢复时使用空的新卷和相同的网关版本。

```sh
umask 077
docker compose stop gateway
docker compose run --rm --no-deps -T gateway tar -C /data -czf - . > read-frog-backup.tar.gz
docker compose start gateway
```

```sh
docker compose run --rm --no-deps -T gateway tar -C /data -xzf - < read-frog-backup.tar.gz
docker compose up -d --build --wait
```

## 本地开发

Node.js 24 下运行 `node --test`。运行 `node src/server.js` 时服务监听 8787，默认数据目录为 `./data`。只使用 Node.js 自带模块。

| 路径 | 方法 | 说明 |
| --- | --- | --- |
| /healthz | GET | 服务和数据库状态 |
| /v1/register、/v1/login | POST | JSON 邮箱 email 和密码 password，返回 id、email、token、expiresAt |
| /v1/session | GET、DELETE | 读取当前会话或注销当前设备 |
| /v1/sync?since=0 | GET | 返回 revision 及此版本后有变动的 documents |
| /v1/sync | PUT | 提交 baseRevision 与变动文档的密文，返回新 revision |

会话与同步接口使用 `Authorization: Bearer <token>`。账号由会话确定。
