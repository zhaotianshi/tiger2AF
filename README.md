# tiger2AF

[English](README_EN.md)

自托管的双重验证码保险库。支持 Google 登录、端到端加密同步、离线验证码、二维码录入和 JSON 备份。可部署到 Docker 或 Cloudflare Workers。

## Google 登录配置

1. 在 Google Cloud Console 的 **Google Auth Platform** 配置应用名称和受众。发布状态为「测试」时，把需要登录的 Google 账号加入测试用户。
2. 创建 **Web 应用** 类型的 OAuth 客户端。在「已获授权的重定向 URI」中填写应用地址加 `/api/auth/google/callback`。例如，生产环境填写 `https://2fa.example.com/api/auth/google/callback`，本地填写 `http://localhost:3000/api/auth/google/callback`。
3. 把下面的配置填到对应部署环境。生产站点使用 HTTPS，本地可使用 HTTP 的 localhost。若两者共用一个客户端，在 Google Cloud 登记两条回调地址。

| 变量 | 值 |
| --- | --- |
| `APP_ORIGIN` | 站点地址，例如 `https://2fa.example.com` |
| `GOOGLE_CLIENT_ID` | Google OAuth 客户端 ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth 客户端密钥 |
| `SESSION_SECRET` | 用以下命令生成的 64 位十六进制字符串。部署后保留同一值，更换会让现有会话失效 |
| `GOOGLE_ALLOWED_EMAIL` | 选填。填写一个 Google 账号邮箱后，只允许该账号登录及访问保险库。 |

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

[Google OpenID Connect 配置文档](https://developers.google.com/identity/openid-connect/openid-connect)

## Docker 或本地运行

复制 [`.env.example`](.env.example) 为 `.env` 并填入上述变量。

```sh
docker compose up -d --build
```

默认访问 `http://localhost:3000`。Docker 容器以 UID 1001 运行，挂载的 `./data` 目录需对该用户可写。数据保存在 `./data/2fa.db`，升级前备份这个目录。生产站点可在 Docker 前配置 HTTPS 反向代理。

在 Node.js 22.9+ 下也可直接运行。端口可通过 `PORT` 设置，SQLite 路径可通过 `DB_PATH` 设置。

```sh
npm ci
npm start
```

## Cloudflare Workers

本地开发时把相同变量写入 `.dev.vars`，按测试端口设置 `APP_ORIGIN` 并登记 Google 回调。生产环境可将上表变量配置为 Worker secrets，仅供个人使用时一并设置 `GOOGLE_ALLOWED_EMAIL`。新版使用 SQLite-backed Durable Objects 存储每个 Google 账号的加密保险库，Wrangler 首次部署时创建绑定。

```sh
npm ci --ignore-scripts
npx wrangler@4.59.1 dev
npx wrangler@4.59.1 deploy
```

站点地址和客户端 ID 也可设为普通 Worker 变量，两个密钥应通过 Worker secrets 配置。GitHub Actions 支持手动部署 Worker，由仓库 Secrets 提供 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。Docker 镜像发布由版本标签或手动触发，通过仓库 Secrets 中的 `DOCKERHUB_USERNAME` 和 `DOCKERHUB_TOKEN` 推送到维护者的 Docker Hub。

## 使用与迁移

- 使用 Google 登录后，点顶部「临时算码」。每行可填一个 Base32 密钥，也可填「标签|密钥」。动态码在浏览器内计算，复制时只包含六位码。关闭弹窗会清空输入和结果。
- 使用 Google 登录后，首次使用时设置保险库口令。口令仅用于浏览器加密和解密密钥，服务器保存的是加密数据。换设备时使用相同的 Google 账号和口令。忘记口令时，可以把先前导出的备份导入另一个保险库。
- 添加单条密钥时，填写邮箱、用户名或自定义名称，粘贴 Base32 密钥，再选择所属服务分组。密钥可保留原有空格和大小写。也可以用摄像头扫码或上传二维码图片。点击验证码即可复制。已解锁的标签页可在会话有效期内离线使用，联网后同步更改。
- 保险库内置 Google、AWS、GitHub、微软和其它分组。可按分组筛选，在添加或编辑密钥时选择分组，导入和导出备份时保留分组。
- 编辑已有条目时可填写新的 Base32 密钥，保存后按新密钥算码。复制手机里原有的条目时，在 Google 身份验证器的「转移账号 → 导出账号」里只勾选一项，再到 tiger2AF 的「添加密钥 → 扫一扫」扫描导出码。网页版在线解锁时会向本站服务器校时。
- 添加或编辑密钥时可展开「备用验证码」，从 Google 下载的 TXT 导入，或粘贴每行一个验证码。TXT 在浏览器里解析，备用验证码随保险库加密保存。使用某条后可删除该行并保存。JSON 导出会包含明文备用验证码。
- 旧版主密码账户的密钥可以迁移。**升级前**用旧版导出 JSON，再登录 tiger2AF，打开保险库并导入该文件。新版按 Google 账号隔离保险库。导出的 JSON 包含明文密钥，请妥善保管。

[上游项目](https://github.com/anduinnn/2fa) · [MIT License](LICENSE)
