import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { DatabaseService } from '../database';
import { Prisma, type ExportJob } from '../generated/prisma/client';
import { artifactDirectory, loadTemplate, packageProject, TemplateError, type Document } from './template';

const day = 86400000;
export const artifactPath = (id: string) => join(artifactDirectory(), id + '.zip');

@Injectable()
export class ExportWorker implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private stopping = false;
  private nextCleanup = 0;
  private readonly logger = new Logger(ExportWorker.name);

  constructor(private readonly db: DatabaseService) {}

  onModuleInit() {
    this.wake();
  }

  wake() {
    if (this.stopping || this.active) return;
    clearTimeout(this.timer);
    this.active = this.run().catch(() => {
      this.logger.error('导出队列暂时不可用，将自动重试');
    }).finally(() => {
      this.active = undefined;
      if (!this.stopping) this.timer = setTimeout(() => this.wake(), 5000);
    });
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }

  private async run() {
    // 持有独占连接期间仅一个执行器可以恢复中断任务和发布文件。
    const client = await this.db.pool.connect();
    const jobs = this.db.client.exportJob;
    let acquired = false;
    try {
      const lock = await client.query('SELECT pg_try_advisory_lock(729164321) AS acquired');
      acquired = lock.rows[0].acquired;
      if (!acquired) return;
      await mkdir(artifactDirectory(), { recursive: true, mode: 0o700 });
      await jobs.updateMany({ where: { status: 'running' }, data: {
        status: 'failed', failureCode: 'WORKER_INTERRUPTED', finishedAt: new Date(), snapshot: Prisma.DbNull,
      } });
      if (Date.now() >= this.nextCleanup) {
        await this.cleanup();
        this.nextCleanup = Date.now() + 60000;
      }
      while (!this.stopping) {
        const task = await jobs.findFirst({ where: { status: 'queued' }, orderBy: { createdAt: 'asc' } });
        if (!task) break;
        await this.execute(task);
      }
    } finally {
      try {
        if (acquired) await client.query('SELECT pg_advisory_unlock(729164321)');
        client.release();
      } catch {
        client.release(true);
      }
    }
  }

  private async cleanup() {
    const artifacts = artifactDirectory();
    const jobs = this.db.client.exportJob;
    await jobs.deleteMany({ where: { finishedAt: { lt: new Date(Date.now() - 7 * day) } } });
    const live = await jobs.findMany({ where: { expiresAt: { gt: new Date() } }, select: { id: true } });
    const keep = new Set(live.map(row => row.id + '.zip'));
    for (const name of await readdir(artifacts)) {
      if (/^[\da-f-]{36}\.zip(\.tmp)?$/.test(name) && !keep.has(name)) {
        await rm(join(artifacts, name), { force: true });
      }
    }
  }

  private async execute(task: ExportJob) {
    const { id, templateVersion, projectVersion } = task;
    const jobs = this.db.client.exportJob;
    const path = artifactPath(id);
    const temp = path + '.tmp';
    const signal = AbortSignal.timeout(120000);
    const stage = async (stage: string) => {
      signal.throwIfAborted();
      await jobs.update({ where: { id }, data: { status: 'running', stage } });
    };
    try {
      await stage('validating');
      if (!task.snapshot) throw new TemplateError('INVALID_SNAPSHOT');
      await stage('collecting_assets');
      const template = await loadTemplate(templateVersion);
      await stage('packaging');
      const zip = await packageProject(task.snapshot as Document, projectVersion, templateVersion, template);
      await stage('publishing');
      const expected = createHash('sha256');
      const source = Readable.from(zip.stream());
      source.on('data', chunk => expected.update(chunk));
      await pipeline(source, createWriteStream(temp, { mode: 0o600 }), { signal });
      const actual = createHash('sha256');
      for await (const chunk of createReadStream(temp, { signal })) actual.update(chunk);
      const sha256 = actual.digest('hex');
      if ((await stat(temp)).size !== zip.size || sha256 !== expected.digest('hex')) {
        throw new TemplateError('ASSET_INTEGRITY_FAILED');
      }
      signal.throwIfAborted();
      await rename(temp, path);
      await jobs.update({ where: { id }, data: {
        status: 'succeeded', stage: 'complete', sizeBytes: zip.size, sha256,
        finishedAt: new Date(), expiresAt: new Date(Date.now() + day), snapshot: Prisma.DbNull,
      } });
    } catch (cause) {
      const failureCode = signal.aborted ? 'EXPORT_TIMEOUT' :
        cause instanceof TemplateError ? cause.message : 'PACKAGING_FAILED';
      await jobs.updateMany({ where: { id, status: { in: ['queued', 'running'] } }, data: {
        status: 'failed', failureCode, finishedAt: new Date(), snapshot: Prisma.DbNull,
      } });
      await rm(temp, { force: true });
      this.logger.warn('导出失败 ' + id + ' ' + failureCode);
    }
  }
}
