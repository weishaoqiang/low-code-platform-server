# 构页后台服务

提供邮箱注册、登录、图形验证码、查询当前用户和退出，以及按用户隔离的项目管理接口。浏览器通过同源 Cookie 使用 PostgreSQL 会话。

## 本地运行

准备 Node.js 24、pnpm 和 PostgreSQL。已有 PostgreSQL 时，可直接在 `.env` 配置连接串。也可以运行以下命令启动本地数据库。

```powershell
docker run --detach --name no-code-auth-db --publish 127.0.0.1:5432:5432 --env POSTGRES_DB=no_code_platform --env POSTGRES_USER=app --env POSTGRES_PASSWORD=app_local postgres:18
```

```powershell
Copy-Item .env.example .env
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

将生成的随机值填入 `.env` 的 `SESSION_SECRET`，再运行迁移并启动后台。

```powershell
pnpm install
pnpm db:migrate
pnpm build
pnpm start
```

仅当 `NODE_ENV=development` 时，允许任意来源携带凭据跨域访问，写请求也跳过来源校验。仅在隔离的本地环境使用此配置。开发时仍需填写有效的 `APP_ORIGIN`，其协议决定 Cookie 的 Secure 属性。浏览器仍会执行 SameSite 限制。

其他环境将 `APP_ORIGIN` 设为浏览器看到的前端来源。前端开发服务器可以代理 `/auth` 和 `/projects` 到后台。生产环境使用 HTTPS。由反向代理终止 TLS 时，按实际拓扑配置 `TRUST_PROXY_HOPS`，并限制后台的直接访问。

## 静态部署包导出

首次使用或更新运行时后，在后端目录执行 `pnpm export:template`。构建机需有已安装依赖的前端仓库，默认读取 `../no-code-platform-v2`，可通过 `EXPORT_EDITOR_DIR` 指定。构建会生成带 SHA-256 版本的模板和配套校验器。部署时把 `.exports/templates` 整体复制到服务端，并保留未完成任务使用的版本。通过 `EXPORT_STORAGE` 可更换私有存储根目录，仅允许受信任的构建流程发布模板。

登录后向 `POST /projects/{projectId}/exports/preflight` 提交保存版本 `version`、业务环境 `environmentId` 和可选的 `deploymentOrigin`。纯静态项目只需版本。检查通过后带上返回的 `templateVersion`，向 `POST /projects/{projectId}/exports` 提交相同参数和 UUID 请求头 `Idempotency-Key`。重试沿用原键。轮询 `Location`，成功后从 `artifact.downloadUrl` 下载 ZIP。

首版采用单实例执行器和持久化本地目录。每用户最多 3 个排队或执行中任务，ZIP 上限 64 MiB，内嵌本地图片原始大小合计上限 24 MiB。产物保留 24 小时，终态任务及幂等记录保留 7 天。重启后继续排队任务，中断任务标为失败，可使用新键重新导出。

## 联调和测试

- 向 Apifox 导入 [Swagger 2.0](docs/openapi.json)，配置服务地址和与 `APP_ORIGIN` 相同的 `Origin` 请求头，保留登录响应设置的 Cookie。
- 登录和注册前分别调用 `GET /auth/captcha?scene=login`、`GET /auth/captcha?scene=register` 获取 SVG 验证码，携带响应设置的会话 Cookie，并在提交时回传 `captcha` 字段。验证码 5 分钟内有效且只能使用一次。
- 前端启动或刷新时调用 `GET /auth/me`。登录接口成功时直接返回用户信息。项目模块可通过 `@CurrentUserId()` 获取当前用户，再校验项目归属。
- 项目接口统一在 `/projects` 下：列表只返回摘要，详情和保存文档才传输完整 `document`；请求体上限 5MB，超限返回 413 `DOCUMENT_TOO_LARGE`；保存文档使用 `version` 乐观锁，冲突返回 409 并带 `currentVersion`。
- 公开注册前接入邮箱验证和密码找回。

用独立测试数据库执行迁移和测试。

```powershell
$env:TEST_DATABASE_URL = 'postgresql://app:app_local@127.0.0.1:5432/no_code_platform_test'
$env:DATABASE_URL = $env:TEST_DATABASE_URL
pnpm db:migrate
pnpm test
```
