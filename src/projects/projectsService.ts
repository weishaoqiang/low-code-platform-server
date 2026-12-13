import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database';
import { Prisma } from '../generated/prisma/client';
import {
  CreateProjectDto,
  DuplicateProjectDto,
  ListProjectsQueryDto,
  SaveProjectDocumentDto,
  UpdateProjectDto,
} from './projectsDto';
import {
  toProjectDetail,
  toProjectSummary,
  type ProjectDetail,
  type ProjectList,
  type ProjectStats,
  type ProjectSummary,
  type SaveProjectDocumentResult,
} from './projectsMapper';

/** 列表查询只取摘要字段，避免把大体积 document 一起读出来。 */
const summarySelect = {
  projectId: true,
  name: true,
  description: true,
  coverUrl: true,
  pageCount: true,
  isFavorite: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} as const;

@Injectable()
export class ProjectsService {
  constructor(private readonly database: DatabaseService) {}

  /** 项目列表：支持视图、搜索、排序和分页。 */
  async list(userId: string, query: ListProjectsQueryDto): Promise<ProjectList> {
    const keyword = query.keyword?.trim();
    const where: Prisma.ProjectWhereInput = {
      ownerId: userId,
      ...(query.view === 'trash' ? { deletedAt: { not: null } } : { deletedAt: null }),
      ...(query.view === 'favorites' ? { isFavorite: true } : {}),
      ...(keyword
        ? {
            OR: [
              { name: { contains: keyword, mode: 'insensitive' } },
              { description: { contains: keyword, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    // recent 固定返回最近更新的 20 条，不参与分页。
    const isRecent = query.view === 'recent';
    const page = isRecent ? 1 : query.page;
    const pageSize = isRecent ? 20 : query.pageSize;
    const [items, total] = await this.database.client.$transaction([
      this.database.client.project.findMany({
        where,
        orderBy: this.buildOrderBy(query),
        skip: isRecent ? 0 : (page - 1) * pageSize,
        take: pageSize,
        select: summarySelect,
      }),
      this.database.client.project.count({ where }),
    ]);

    return { items: items.map(toProjectSummary), total, page, pageSize };
  }

  /** 侧栏数量统计。 */
  async stats(userId: string): Promise<ProjectStats> {
    const [all, favorites, trash] = await this.database.client.$transaction([
      this.database.client.project.count({ where: { ownerId: userId, deletedAt: null } }),
      this.database.client.project.count({
        where: { ownerId: userId, deletedAt: null, isFavorite: true },
      }),
      this.database.client.project.count({ where: { ownerId: userId, deletedAt: { not: null } } }),
    ]);
    return { all, favorites, trash };
  }

  /** 新建项目，导入复用同一入口。 */
  async create(userId: string, dto: CreateProjectDto): Promise<ProjectDetail> {
    const projectId = randomUUID();
    const pageCount = countPages(dto.document);
    const project = await this.database.client.project.create({
      data: {
        projectId,
        ownerId: userId,
        name: dto.name,
        description: normalizeDescription(dto.description),
        document: buildDocument(dto.document, projectId, dto.name) as Prisma.InputJsonValue,
        pageCount,
      },
    });
    return toProjectDetail(project);
  }

  /** 打开项目，返回完整文档。 */
  async detail(userId: string, projectId: string): Promise<ProjectDetail> {
    const project = await this.findActiveProject(userId, projectId);
    return toProjectDetail(project);
  }

  /** 保存文档，使用 version 做乐观锁。 */
  async saveDocument(
    userId: string,
    projectId: string,
    dto: SaveProjectDocumentDto,
  ): Promise<SaveProjectDocumentResult> {
    if (dto.document.id !== projectId) {
      throw new BadRequestException('文档 ID 与项目 ID 不一致');
    }
    const pageCount = countPages(dto.document);

    // 只读取名称，避免自动保存时把整个 document 读出来。
    const existing = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId, deletedAt: null },
      select: { name: true },
    });
    if (!existing) {
      throw new NotFoundException('项目不存在或已删除');
    }

    try {
      const saved = await this.database.client.project.update({
        where: { projectId, ownerId: userId, deletedAt: null, version: dto.baseVersion },
        data: {
          // 文档内的名称始终以项目行为准，避免重命名后被旧文档覆盖。
          document: buildDocument(dto.document, projectId, existing.name) as Prisma.InputJsonValue,
          pageCount,
          version: { increment: 1 },
        },
        select: { version: true, updatedAt: true, pageCount: true },
      });
      return {
        version: saved.version,
        updatedAt: saved.updatedAt.toISOString(),
        pageCount: saved.pageCount,
      };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        const current = await this.database.client.project.findFirst({
          where: { projectId, ownerId: userId, deletedAt: null },
          select: { version: true },
        });
        if (!current) {
          throw new NotFoundException('项目不存在或已删除');
        }
        throw new ConflictException('项目已在其他窗口更新，请刷新后重试');
      }
      throw error;
    }
  }

  /** 重命名、修改描述、收藏。 */
  async update(userId: string, projectId: string, dto: UpdateProjectDto): Promise<ProjectSummary> {
    const hasName = dto.name !== undefined;
    const hasDescription = dto.description !== undefined;
    const hasFavorite = dto.isFavorite !== undefined;
    if (!hasName && !hasDescription && !hasFavorite) {
      throw new BadRequestException('至少需要修改一个字段');
    }

    const existing = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId, deletedAt: null },
      select: { name: true },
    });
    if (!existing) {
      throw new NotFoundException('项目不存在或已删除');
    }

    const data: Prisma.ProjectUpdateInput = {};
    if (dto.name !== undefined) {
      data.name = dto.name;
      // 重命名递增版本，仍然打开的旧编辑器保存时会得到 409。
      if (dto.name !== existing.name) {
        data.version = { increment: 1 };
      }
    }
    if (hasDescription) {
      data.description = normalizeDescription(dto.description);
    }
    if (hasFavorite) {
      data.isFavorite = dto.isFavorite;
    }

    try {
      const updated = await this.database.client.project.update({
        where: { projectId, ownerId: userId, deletedAt: null },
        data,
        select: summarySelect,
      });
      return toProjectSummary(updated);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException('项目不存在或已删除');
      }
      throw error;
    }
  }

  /** 复制项目，文档深拷贝并强制换新 ID。 */
  async duplicate(
    userId: string,
    projectId: string,
    dto: DuplicateProjectDto,
  ): Promise<ProjectDetail> {
    const source = await this.findActiveProject(userId, projectId);

    const newProjectId = randomUUID();
    // 默认名称可能超过 80 个字符，按字符截断，避免写库失败。
    const name = clampProjectName(dto.name ?? `${source.name} 副本`);
    const document = buildDocument(asDocument(source.document), newProjectId, name);
    const project = await this.database.client.project.create({
      data: {
        projectId: newProjectId,
        ownerId: userId,
        name,
        description: source.description,
        document: document as Prisma.InputJsonValue,
        pageCount: countPages(document),
        coverUrl: source.coverUrl,
      },
    });
    return toProjectDetail(project);
  }

  /** 软删除，重复调用保持幂等。 */
  async remove(userId: string, projectId: string): Promise<void> {
    const project = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId },
      select: { deletedAt: true },
    });
    if (!project) {
      throw new NotFoundException('项目不存在或已删除');
    }
    if (project.deletedAt) {
      return;
    }
    await this.database.client.project.update({
      where: { projectId },
      data: { deletedAt: new Date() },
    });
  }

  /** 从回收站恢复。 */
  async restore(userId: string, projectId: string): Promise<void> {
    const project = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId },
      select: { deletedAt: true },
    });
    if (!project) {
      throw new NotFoundException('项目不存在或已删除');
    }
    if (!project.deletedAt) {
      throw new NotFoundException('项目不在回收站');
    }
    await this.database.client.project.update({
      where: { projectId },
      data: { deletedAt: null },
    });
  }

  /** 彻底删除，仅允许回收站中的项目。 */
  async permanentDelete(userId: string, projectId: string): Promise<void> {
    const project = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId },
      select: { deletedAt: true },
    });
    if (!project) {
      throw new NotFoundException('项目不存在或已删除');
    }
    if (!project.deletedAt) {
      throw new ConflictException('请先将项目移入回收站');
    }
    await this.database.client.project.delete({ where: { projectId } });
  }

  /** 查询当前用户未删除的项目，不存在与无权限统一返回 404。 */
  private async findActiveProject(userId: string, projectId: string) {
    const project = await this.database.client.project.findFirst({
      where: { projectId, ownerId: userId, deletedAt: null },
    });
    if (!project) {
      throw new NotFoundException('项目不存在或已删除');
    }
    return project;
  }

  /** recent 固定按更新时间倒序，trash 固定按删除时间倒序，其余遵循查询参数。 */
  private buildOrderBy(query: ListProjectsQueryDto): Prisma.ProjectOrderByWithRelationInput {
    if (query.view === 'recent') {
      return { updatedAt: 'desc' };
    }
    if (query.view === 'trash') {
      return { deletedAt: 'desc' };
    }
    switch (query.sort) {
      case 'name':
        return { name: query.order };
      case 'createdAt':
        return { createdAt: query.order };
      default:
        return { updatedAt: query.order };
    }
  }
}

/** 计算页数；pages 缺省按 0 处理，存在但不是数组时拒绝。 */
function countPages(document: Record<string, unknown>): number {
  const pages = document.pages;
  if (pages === undefined) {
    return 0;
  }
  if (!Array.isArray(pages)) {
    throw new BadRequestException('项目文档 pages 必须是数组');
  }
  return pages.length;
}

/** 强制文档内的 id 和 name 与项目行一致。 */
function buildDocument(
  document: Record<string, unknown>,
  projectId: string,
  name: string,
): Record<string, unknown> {
  return { ...document, id: projectId, name };
}

/** 空描述统一存 null。 */
function normalizeDescription(description: string | undefined): string | null | undefined {
  if (description === undefined) {
    return undefined;
  }
  const trimmed = description.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** JSON 列转普通对象，异常结构按空文档兜底。 */
function asDocument(value: Prisma.JsonValue): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 按 Unicode 字符截断项目名，避免默认副本名超过数据库长度。 */
function clampProjectName(name: string): string {
  return Array.from(name).slice(0, 80).join('');
}
