import { HttpException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database';
import type { ExportJob } from '../generated/prisma/client';
import { projectNotFound, projectVersionConflict } from '../projects/projectsErrors';
import { inspect, type Options } from './preflight';
import { currentVersion, type Document } from './template';
import { ExportWorker } from './worker';

export function failure(status: number, error: string, message: string, extra = {}) {
  return new HttpException({ error, message, ...extra }, status);
}

export function describe(job: ExportJob) {
  const { id, projectId, status, stage, projectVersion, templateVersion, environmentId, createdAt,
    finishedAt, failureCode, fileName, sizeBytes, sha256, expiresAt } = job;
  const url = '/projects/' + projectId + '/exports/' + id + '/download';
  return {
    id, projectVersion, templateVersion, environmentId: environmentId ?? undefined,
    status, createdAt, stage: stage ?? undefined, finishedAt: finishedAt ?? undefined,
    artifact: status === 'succeeded' && expiresAt ? {
      fileName, sizeBytes, sha256, expiresAt, downloadUrl: expiresAt.getTime() > Date.now() ? url : undefined,
    } : undefined,
    failure: failureCode ? { code: failureCode, stage, message: failureCode === 'WORKER_INTERRUPTED'
      ? '执行器已重启，请重新导出。' : '请检查项目资源及运行模板后重新导出。' } : undefined,
  };
}

@Injectable()
export class ExportService {
  constructor(private readonly db: DatabaseService, private readonly worker: ExportWorker) {}

  private async project(userId: string, projectId: string) {
    const project = await this.db.client.project.findFirst({
      where: { ownerId: userId, projectId, deletedAt: null }, select: { document: true, version: true, name: true },
    });
    if (!project) throw projectNotFound();
    return { ...project, document: { ...(project.document as Document), id: projectId, name: project.name } };
  }

  async preflight(userId: string, projectId: string, options: Options) {
    const project = await this.project(userId, projectId);
    if (project.version !== options.version) throw projectVersionConflict(project.version);
    const version = await currentVersion();
    return (await inspect(project.document, options, version)).report;
  }

  async create(userId: string, projectId: string, key: string, options: Options, templateVersion: string) {
    const project = await this.project(userId, projectId);
    const identity = { userId, projectId, key };
    const unique = { userId_projectId_key: identity };
    const environmentId = options.environmentId ?? null;
    const deploymentOrigin = options.deploymentOrigin ?? null;
    function replay(job: ExportJob) {
      if (job.projectVersion !== options.version || job.templateVersion !== templateVersion ||
          job.environmentId !== environmentId || job.deploymentOrigin !== deploymentOrigin) {
        throw failure(409, 'IDEMPOTENCY_CONFLICT', '该幂等键已用于其他导出参数。');
      }
      return job;
    }
    const previous = await this.db.client.exportJob.findFirst({
      where: { ...identity, project: { ownerId: userId, deletedAt: null } },
    });
    if (previous) return replay(previous);
    // 耗时的发布检查放在事务之外，入队时复核所有可能变化的条件。
    const check = project.version === options.version && templateVersion === await currentVersion()
      ? await inspect(project.document, options, templateVersion) : undefined;
    const job = await this.db.client.$transaction(async tx => {
      await tx.$queryRaw`SELECT user_id FROM users WHERE user_id = ${userId}::uuid FOR UPDATE`;
      const [current] = await tx.$queryRaw<{ version: number }[]>`
        SELECT version FROM projects WHERE project_id = ${projectId}::uuid
        AND owner_id = ${userId}::uuid AND deleted_at IS NULL FOR UPDATE`;
      if (!current) throw projectNotFound();
      const existing = await tx.exportJob.findUnique({ where: unique });
      if (existing) return replay(existing);
      if (current.version !== options.version || project.version !== current.version) {
        throw projectVersionConflict(current.version);
      }
      const currentTemplateVersion = await currentVersion();
      if (!check || templateVersion !== currentTemplateVersion) {
        throw failure(409, 'TEMPLATE_CHANGED', '模板已更新，请重新检查。', { currentTemplateVersion });
      }
      if (!check.report.canExport || !check.snapshot) {
        throw failure(422, 'EXPORT_BLOCKED', '请先解决发布检查中的问题。', { issues: check.report.issues });
      }
      const pending = await tx.exportJob.count({ where: { userId, status: { in: ['queued', 'running'] } } });
      if (pending >= 3) throw failure(429, 'EXPORT_LIMIT_REACHED', '请等待已有任务完成。');
      return tx.exportJob.create({ data: {
        ...identity, environmentId, deploymentOrigin, templateVersion, projectVersion: current.version,
        snapshot: JSON.parse(JSON.stringify(check.snapshot)),
        fileName: project.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_') + '-static.zip',
      } });
    });
    this.worker.wake();
    return job;
  }

  async find(userId: string, projectId: string, id: string) {
    const job = await this.db.client.exportJob.findFirst({
      where: { id, userId, projectId, project: { ownerId: userId, deletedAt: null } },
      omit: { snapshot: true },
    });
    if (!job) throw projectNotFound();
    return { ...job, snapshot: null };
  }
}
