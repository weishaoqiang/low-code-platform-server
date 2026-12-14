# Tenon 项目管理接口设计

> 后端：NestJS + Prisma + PostgreSQL  
> 认证：沿用现有 `AuthGuard`、`CurrentUserId` 和 Cookie 会话  
> 前端：`no-code-platform-v2`，路由 `/projects` 与 `/editor/:projectId`

## 1. 目标

支持一个登录用户创建、查看、编辑、复制、删除多个项目，并保证：

- 用户只能访问自己的项目
- 列表只返回摘要，不传输完整项目文档
- 编辑器按 `projectId` 读写完整 `document`
- 自动保存使用 `version` 做乐观锁，避免多窗口互相覆盖
- 删除进入回收站，可恢复
- 新建和导入共用同一个创建接口

## 2. 通用约定

### 2.1 路径

所有项目接口与现有 `/auth` 平级：

```text
/projects
/projects/stats
/projects/:projectId
/projects/:projectId/document
/projects/:projectId/duplicate
/projects/:projectId/restore
/projects/:projectId/permanent
```

### 2.2 认证与归属

- 全部接口受 `AuthGuard` 保护，不使用 `@PublicRoute()`
- 使用 `@CurrentUserId()` 获取当前用户
- 所有查询都必须带 `ownerId`
- 前端不传 `ownerId`，后端不能信任请求体中的用户信息
- 访问别人的项目统一返回 `404`，避免泄露项目是否存在

### 2.3 错误格式

沿用 NestJS 默认格式：

```json
{
  "statusCode": 400,
  "message": ["项目名称不能为空"]
}
```

| 状态码 | 场景 |
| --- | --- |
| `400` | 参数校验失败、document 结构不合法 |
| `401` | 未登录或会话失效 |
| `404` | 项目不存在、已删除、无权限 |
| `409` | 保存版本冲突；对未删除项目执行彻底删除 |
| `413` | 项目文档超过大小限制 |
| `429` | 项目接口限流（可选） |

### 2.4 时间与 ID

- `projectId` 使用 UUID，与 `User.userId` 保持一致
- 所有时间使用 ISO 8601 字符串
- `createdAt`、`updatedAt`、`deletedAt` 由数据库维护

### 2.5 同源校验

现有 `app.ts` 已对所有非 `GET/HEAD/OPTIONS` 请求校验 `Origin`。  
项目接口的 `POST/PUT/PATCH/DELETE` 继续沿用这一层，不需要单独实现 CSRF。

## 3. 数据模型

### 3.1 Prisma Schema

在 `User` 模型中增加关系：

```prisma
model User {
  userId       String    @id @default(uuid()) @map("user_id") @db.Uuid
  email        String    @unique @db.VarChar(254)
  passwordHash String    @map("password_hash")
  createdAt    DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  projects     Project[]

  @@map("users")
}
```

新增 `Project`：

```prisma
model Project {
  projectId   String    @id @default(uuid()) @map("project_id") @db.Uuid
  ownerId     String    @map("owner_id") @db.Uuid
  name        String    @db.VarChar(80)
  description String?   @db.VarChar(500)
  document    Json
  pageCount   Int       @default(0) @map("page_count")
  coverUrl    String?   @map("cover_url") @db.VarChar(2048)
  isFavorite  Boolean   @default(false) @map("is_favorite")
  version     Int       @default(1)
  createdAt   DateTime  @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt   DateTime  @updatedAt @map("updated_at") @db.Timestamptz(3)
  deletedAt   DateTime? @map("deleted_at") @db.Timestamptz(3)
  owner       User      @relation(fields: [ownerId], references: [userId], onDelete: Cascade)

  @@index([ownerId, deletedAt, updatedAt])
  @@index([ownerId, isFavorite])
  @@map("projects")
}
```

说明：

- `document` 存完整项目 JSON，结构由前端项目模型决定
- `pageCount` 从 `document.pages.length` 计算并落库，供列表使用
- `coverUrl` 首版可为空，前端用项目名生成默认封面
- `version` 每次保存文档时自增
- `deletedAt` 不为空表示在回收站

### 3.2 返回模型

**ProjectSummary**

```ts
interface ProjectSummary {
  id: string
  name: string
  description: string | null
  coverUrl: string | null
  pageCount: number
  isFavorite: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}
```

**ProjectDetail**：在摘要基础上增加：

```ts
interface ProjectDetail extends ProjectSummary {
  version: number
  document: Record<string, unknown>
}
```

> 本文示例中的 `document` 只展示外层字段；`pages` 内部节点结构由前端项目 schema 定义，后端按 JSON 透传存储。`pageCount` 始终由后端按实际 `document.pages.length` 计算，示例数值仅作展示。

## 4. DTO 与校验

建议放在 `src/projects/projectsDto.ts`。

### 4.1 列表查询 DTO

```ts
export class ListProjectsQueryDto {
  @IsOptional()
  @IsIn(['all', 'recent', 'favorites', 'trash'])
  view?: 'all' | 'recent' | 'favorites' | 'trash' = 'all';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  keyword?: string;

  @IsOptional()
  @IsIn(['updatedAt', 'createdAt', 'name'])
  sort?: 'updatedAt' | 'createdAt' | 'name' = 'updatedAt';

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc' = 'desc';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 24;
}
```

### 4.2 创建 DTO

```ts
export class CreateProjectDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 80, { message: '项目名称长度应为 1-80 个字符' })
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '项目描述不能超过 500 个字符' })
  description?: string;

  @IsObject({ message: '项目文档格式不正确' })
  document!: Record<string, unknown>;
}
```

### 4.3 保存文档 DTO

```ts
export class SaveProjectDocumentDto {
  @IsObject({ message: '项目文档格式不正确' })
  document!: Record<string, unknown>;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  version!: number;
}
```

### 4.4 更新元信息 DTO

```ts
export class UpdateProjectDto {
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 80, { message: '项目名称长度应为 1-80 个字符' })
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: '项目描述不能超过 500 个字符' })
  description?: string;

  @IsOptional()
  @IsBoolean()
  isFavorite?: boolean;
}
```

至少传一个字段；服务层校验为空时返回 `400`。

### 4.5 复制 DTO

```ts
export class DuplicateProjectDto {
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Length(1, 80)
  name?: string;
}
```

## 5. 接口详情

### 5.1 GET /projects

项目列表、搜索、排序、分页。

**Query**

| 参数 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `view` | `all \| recent \| favorites \| trash` | `all` | 侧栏分类 |
| `keyword` | string | 无 | 名称/描述模糊搜索，最长 80 |
| `sort` | `updatedAt \| createdAt \| name` | `updatedAt` | 排序字段 |
| `order` | `asc \| desc` | `desc` | 排序方向 |
| `page` | number | `1` | 页码 |
| `pageSize` | number | `24` | 每页数量，最大 100 |

**view 语义**

- `all`：`deletedAt = null`
- `recent`：`deletedAt = null`，按 `updatedAt` 倒序，取前 20 条
- `favorites`：`deletedAt = null AND isFavorite = true`
- `trash`：`deletedAt != null`，按 `deletedAt` 倒序

**响应 200**

```json
{
  "items": [
    {
      "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
      "name": "官网改版",
      "description": "企业官网项目",
      "coverUrl": null,
      "pageCount": 8,
      "isFavorite": false,
      "createdAt": "2026-12-01T10:00:00.000Z",
      "updatedAt": "2026-12-13T09:30:00.000Z",
      "deletedAt": null
    }
  ],
  "total": 12,
  "page": 1,
  "pageSize": 24
}
```

**实现要点**

- `where.ownerId = CurrentUserId`
- `keyword` 使用 `contains` + `mode: 'insensitive'`，同时匹配 `name` 和 `description`
- `pageCount`、`coverUrl` 直接从表读取
- 列表不返回 `document`

### 5.2 GET /projects/stats（可选）

用于侧栏数量角标。

**响应 200**

```json
{
  "all": 12,
  "favorites": 3,
  "trash": 1
}
```

实现上用 `count` 或 `groupBy`，全部限定当前 `ownerId`。

### 5.3 POST /projects

新建项目。导入也复用此接口。

**请求体**

```json
{
  "name": "未命名项目",
  "description": null,
  "document": {
    "id": "临时ID",
    "name": "未命名项目",
    "pages": []
  }
}
```

**规则**

- `name` 必填，1-80 字符，trim 后不能为空
- `description` 选填，最长 500；空字符串按 `null` 落库
- `document` 必填，必须是对象
- 后端生成新的 `projectId`
- 强制同步 `document.id = projectId`、`document.name = name`
- `pageCount = document.pages.length`，`pages` 不存在时按 0 处理
- `version = 1`，`isFavorite = false`，`deletedAt = null`
- 导入时前端解析 JSON 后提交 `document`，后端忽略原 ID，创建为当前用户的新项目

**响应 201**

返回完整 `ProjectDetail`：

```json
{
  "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
  "name": "未命名项目",
  "description": null,
  "coverUrl": null,
  "pageCount": 0,
  "isFavorite": false,
  "version": 1,
  "createdAt": "2026-12-13T10:00:00.000Z",
  "updatedAt": "2026-12-13T10:00:00.000Z",
  "deletedAt": null,
  "document": {
    "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
    "name": "未命名项目",
    "pages": []
  }
}
```

**文档大小限制**

项目文档可能较大，建议为 JSON body 设置 5MB 上限，例如：

```ts
app.use(json({ limit: '5mb' }));
```

超限返回 `413`。

### 5.4 GET /projects/:projectId

打开项目时调用，返回完整文档。

**响应 200**

```json
{
  "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
  "name": "官网改版",
  "description": "企业官网项目",
  "coverUrl": null,
  "pageCount": 8,
  "isFavorite": false,
  "version": 7,
  "createdAt": "2026-12-01T10:00:00.000Z",
  "updatedAt": "2026-12-13T09:30:00.000Z",
  "deletedAt": null,
  "document": {
    "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
    "name": "官网改版",
    "pages": []
  }
}
```

**规则**

- `where: { projectId, ownerId }`
- `deletedAt != null` 返回 `404`，提示项目已删除
- 不属于当前用户返回 `404`

### 5.5 PUT /projects/:projectId/document

编辑器自动保存完整文档。

**请求体**

```json
{
  "document": {
    "version": 1,
    "id": "0d7f5c1e-2d8f-4a3c-9f5e-1a2b3c4d5e6f",
    "name": "官网改版",
    "pages": []
  },
  "version": 7
}
```

**规则**

- `document` 通过服务端结构校验（`document.version === 1`、`pages` 及节点树合法），失败返回 `422 INVALID_DOCUMENT` 并带 `path`
- `document.id` 与路径不一致时以路径为准强制覆盖，返回 `200`
- `document.name` 始终覆盖为项目名
- `version` 必传
- 仅允许保存未删除、属于当前用户的项目，否则 `404`
- `pageCount = document.pages.length`
- 成功后 `version + 1`，更新 `updatedAt`
- 文档超过 5MB 返回 `413 DOCUMENT_TOO_LARGE`

**乐观锁**

版本比对与自增在同一事务内完成，通过行锁串行化同一项目的并发保存：

```ts
await prisma.$transaction(async (tx) => {
  const rows = await tx.$queryRaw`
    SELECT version, name FROM projects
    WHERE project_id = CAST(${projectId} AS uuid)
      AND owner_id = CAST(${userId} AS uuid)
      AND deleted_at IS NULL
    FOR UPDATE`;
  if (rows.length === 0) throw notFound();              // 404
  if (rows[0].version !== dto.version) {
    throw versionConflict(rows[0].version);              // 409 + currentVersion
  }
  await tx.project.update({
    where: { projectId },
    data: { document, pageCount, version: { increment: 1 } },
  });
});
```

- 未命中行：项目不存在、已删除、无权限，统一 `404`
- 版本不一致：`409`，响应带 `currentVersion`

**响应 200**

```json
{
  "version": 8,
  "updatedAt": "2026-12-13T10:05:00.000Z",
  "pageCount": 8
}
```

**响应 409**

```json
{
  "statusCode": 409,
  "error": "VERSION_CONFLICT",
  "message": "项目已在其他窗口保存，当前版本为 8",
  "currentVersion": 8
}
```

### 5.6 PATCH /projects/:projectId

重命名、改描述、收藏。

**请求体**

```json
{
  "name": "官网改版 2026",
  "description": "新版官网",
  "isFavorite": true
}
```

至少传一个字段。

**规则**

- `name` 1-80 字符
- `description` 最长 500
- 修改 `name` 时同步更新 `document.name`，并建议 `version + 1`，避免仍打开的旧编辑器用旧文档覆盖新名称
- 只改 `isFavorite` 时不需要读取 document
- 项目必须未删除且属于当前用户

**响应 200**

返回更新后的 `ProjectSummary`。

### 5.7 POST /projects/:projectId/duplicate

复制项目。

**请求体**

```json
{
  "name": "官网改版 副本"
}
```

`name` 可选；不传时使用 `${source.name} 副本`。

**复制规则**

- 新 `projectId`
- `ownerId` 为当前用户
- `name` 使用请求名称或默认名称
- `document` 深拷贝，强制更新 `document.id`、`document.name`
- `pageCount` 重新计算
- `version = 1`
- `isFavorite = false`
- `deletedAt = null`
- 源项目必须未删除且属于当前用户

**响应 201**

返回新项目 `ProjectDetail`。

### 5.8 DELETE /projects/:projectId

软删除，移入回收站。

**规则**

- 仅允许项目所有者
- 写入 `deletedAt = now`
- 已删除项目重复调用返回 `204`，保持幂等

**响应 204**

### 5.9 POST /projects/:projectId/restore

从回收站恢复。

**规则**

- 仅允许项目所有者
- 仅允许 `deletedAt != null` 的项目
- 恢复后 `deletedAt = null`
- 项目不存在返回 `404`

**响应 204**

### 5.10 DELETE /projects/:projectId/permanent

彻底删除。

**规则**

- 仅允许项目所有者
- 仅允许已进入回收站的项目
- 未删除项目调用返回 `409`
- 不存在返回 `404`

**响应 204**

## 6. 页面操作与接口对应

| 页面操作 | 接口 |
| --- | --- |
| 进入「全部项目」 | `GET /projects?view=all` |
| 「最近编辑」 | `GET /projects?view=recent` |
| 「我的收藏」 | `GET /projects?view=favorites` |
| 「回收站」 | `GET /projects?view=trash` |
| 搜索 | `GET /projects?keyword=xxx` |
| 排序 | `GET /projects?sort=updatedAt&order=desc` |
| 新建项目 | `POST /projects` |
| 打开项目 | `GET /projects/:projectId` |
| 编辑器自动保存 | `PUT /projects/:projectId/document` |
| 重命名 / 收藏 | `PATCH /projects/:projectId` |
| 复制项目 | `POST /projects/:projectId/duplicate` |
| 删除项目 | `DELETE /projects/:projectId` |
| 恢复项目 | `POST /projects/:projectId/restore` |
| 导入项目 | 解析 JSON 后 `POST /projects` |
| 导出项目 | `GET /projects/:projectId`，前端下载 `document` |

## 7. 建议的后端文件结构

```text
src/projects/
  projectsModule.ts
  projectsController.ts
  projectsService.ts
  projectsDto.ts
  projectsMapper.ts
```

`projectsModule.ts` 需要导入 `DatabaseModule`，并注册 Controller 和 Service。  
`AuthGuard` 是全局 Guard，不需要在项目模块重复注册。

### 7.1 Controller 方法建议

```ts
@Controller('projects')
export class ProjectsController {
  @Get()
  list(@CurrentUserId() userId: string, @Query() query: ListProjectsQueryDto) {}

  @Get('stats')
  stats(@CurrentUserId() userId: string) {}

  @Post()
  create(@CurrentUserId() userId: string, @Body() dto: CreateProjectDto) {}

  @Get(':projectId')
  detail(@CurrentUserId() userId: string, @Param('projectId', ParseUUIDPipe) projectId: string) {}

  @Put(':projectId/document')
  saveDocument(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: SaveProjectDocumentDto,
  ) {}

  @Patch(':projectId')
  update(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: UpdateProjectDto,
  ) {}

  @Post(':projectId/duplicate')
  duplicate(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: DuplicateProjectDto,
  ) {}

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUserId() userId: string, @Param('projectId', ParseUUIDPipe) projectId: string) {}

  @Post(':projectId/restore')
  @HttpCode(HttpStatus.NO_CONTENT)
  restore(@CurrentUserId() userId: string, @Param('projectId', ParseUUIDPipe) projectId: string) {}

  @Delete(':projectId/permanent')
  @HttpCode(HttpStatus.NO_CONTENT)
  permanentDelete(@CurrentUserId() userId: string, @Param('projectId', ParseUUIDPipe) projectId: string) {}
}
```

注意：如果 `@Get('stats')` 放在 `@Get(':projectId')` 之后，Nest 会把 `stats` 当成 `projectId`。Controller 中要把 `stats` 路由写在 `:projectId` 之前。

## 8. 前端对接约定

- Vite 开发代理新增 `/projects` 到 `http://localhost:3000`
- 登录后默认进入 `/projects`
- 项目列表使用摘要接口，不加载 `document`
- 打开项目进入 `/editor/:projectId`，先 `GET /projects/:projectId`
- 编辑器自动保存 800–1500ms 防抖，携带 `version`
- 保存返回 `409` 时读取 `currentVersion`，由用户选择覆盖或加载最新
- 保存返回 `422` 时展示 `message`，开发期可参考 `path`
- 导入 JSON 后调用 `POST /projects`，忽略文件里的原 ID
- 导出直接使用 `GET /projects/:projectId` 返回的 `document`

## 9. 验收用例

1. 用户 A 登录后只能看到自己的项目，访问用户 B 的项目返回 `404`
2. 新建项目后列表出现，`pageCount` 与 `document.pages.length` 一致
3. 搜索名称和描述都能命中，清空搜索恢复原列表
4. `view=recent` 按更新时间倒序，`view=favorites` 只返回收藏项目
5. 编辑器保存后 `version` 自增，`updatedAt` 更新
6. 用旧 `version` 保存返回 `409`，响应含 `currentVersion`
7. 删除项目后进入回收站，列表普通视图不可见
8. 恢复后重新出现在普通列表
9. 复制项目生成新 ID，文档内容一致，修改副本不影响原项目
10. 导入项目生成新 ID，原文件 ID 不生效
11. 超过 5MB 的文档返回 `413`
12. 未登录访问任意项目接口返回 `401`

## 10. 首版范围建议

建议首版包含：

- 列表、搜索、排序、分页
- 新建、打开、保存
- 重命名、复制、软删除、恢复
- `version` 乐观锁
- 导入/导出

可以延后：

- 收藏及侧栏收藏计数
- 彻底删除
- 项目封面自动生成/上传
- 项目限流
- 团队协作与共享

如果首版不做收藏和回收站，可先去掉 `view=favorites/trash`、`isFavorite`、`restore`、`permanent`，但建议保留 `deletedAt` 和 `version` 字段，后续扩展不需要改表。
