import type { Prisma } from '../generated/prisma/client';

/** 列表返回的项目摘要，不含 document。 */
export interface ProjectSummary {
  id: string;
  name: string;
  description: string | null;
  coverUrl: string | null;
  pageCount: number;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

/** 项目详情，在摘要基础上增加版本和完整文档。 */
export interface ProjectDetail extends ProjectSummary {
  version: number;
  document: Record<string, unknown>;
}

/** 列表分页结果。 */
export interface ProjectList {
  items: ProjectSummary[];
  total: number;
  page: number;
  pageSize: number;
}

/** 侧栏数量统计。 */
export interface ProjectStats {
  all: number;
  favorites: number;
  trash: number;
}

/** 保存文档后的轻量结果，避免回传完整文档。 */
export interface SaveProjectDocumentResult {
  version: number;
  updatedAt: string;
  pageCount: number;
}

/** Mapper 只依赖项目行的摘要字段，便于列表查询复用。 */
export interface ProjectSummaryRow {
  projectId: string;
  name: string;
  description: string | null;
  coverUrl: string | null;
  pageCount: number;
  isFavorite: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
}

/** 数据库行转列表摘要。 */
export function toProjectSummary(project: ProjectSummaryRow): ProjectSummary {
  return {
    id: project.projectId,
    name: project.name,
    description: project.description,
    coverUrl: project.coverUrl,
    pageCount: project.pageCount,
    isFavorite: project.isFavorite,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
    deletedAt: project.deletedAt?.toISOString() ?? null,
  };
}

/** 数据库行转详情；id 和 name 始终以项目行为准，避免文档内旧值泄露。 */
export function toProjectDetail(
  project: ProjectSummaryRow & { version: number; document: Prisma.JsonValue },
): ProjectDetail {
  const document = isJsonObject(project.document) ? project.document : {};
  return {
    ...toProjectSummary(project),
    version: project.version,
    document: { ...document, id: project.projectId, name: project.name },
  };
}

/** 判断 JSON 值是否为普通对象，数组和 null 都视为无效文档。 */
function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
