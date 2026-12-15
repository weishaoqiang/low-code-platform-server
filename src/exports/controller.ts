import {
  Body, Controller, Get, Header, Headers, HttpCode, HttpException, Param, ParseUUIDPipe, Post,
  Res, StreamableFile,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { Response } from 'express';
import { open } from 'node:fs/promises';
import { CurrentUserId } from '../auth/authGuard';
import { describe, ExportService, failure } from './service';
import { artifactPath } from './worker';

function invalid(): never {
  throw failure(400, 'INVALID_BODY', '请检查项目版本、发布参数及幂等键。');
}

function options(body: unknown, create = false) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
  const keys = ['version', 'environmentId', 'deploymentOrigin'];
  if (create) keys.push('templateVersion');
  if (Object.keys(body).some(key => !keys.includes(key))) invalid();
  const { version, environmentId, deploymentOrigin, templateVersion } = body as Record<string, unknown>;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) invalid();
  if (environmentId !== undefined && (typeof environmentId !== 'string' || !environmentId.trim())) invalid();
  if (create && (typeof templateVersion !== 'string' || !templateVersion.trim())) invalid();
  let origin: string | undefined;
  if (deploymentOrigin !== undefined) {
    if (typeof deploymentOrigin !== 'string' || !/^https?:\/\/[^/?#@\\\s]+$/i.test(deploymentOrigin)) invalid();
    try { origin = new URL(deploymentOrigin).origin; } catch { invalid(); }
  }
  return { version, environmentId, deploymentOrigin: origin, templateVersion: String(templateVersion ?? '') };
}

@Controller('projects/:projectId/exports')
export class ExportsController {
  constructor(private readonly service: ExportService) {}

  @Post('preflight')
  @HttpCode(200)
  preflight(@CurrentUserId() user: string, @Param('projectId', ParseUUIDPipe) project: string,
    @Body() body: unknown) {
    return this.service.preflight(user, project, options(body));
  }

  @Post()
  @HttpCode(202)
  async create(@CurrentUserId() user: string, @Param('projectId', ParseUUIDPipe) project: string,
    @Headers('idempotency-key') key: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    if (!isUUID(key)) invalid();
    const input = options(body, true);
    try {
      const job = await this.service.create(user, project, key, input, input.templateVersion);
      res.setHeader('Location', '/projects/' + project + '/exports/' + job.id);
      return describe(job);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) res.setHeader('Retry-After', '5');
      throw error;
    }
  }

  @Get(':exportId')
  @Header('Cache-Control', 'private, no-store')
  async status(@CurrentUserId() user: string, @Param('projectId', ParseUUIDPipe) project: string,
    @Param('exportId', ParseUUIDPipe) id: string) {
    return describe(await this.service.find(user, project, id));
  }

  @Get(':exportId/download')
  @Header('Cache-Control', 'private, no-store')
  async download(@CurrentUserId() user: string, @Param('projectId', ParseUUIDPipe) project: string,
    @Param('exportId', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const job = await this.service.find(user, project, id);
    if (job.status === 'failed') throw failure(409, 'EXPORT_FAILED', '导出失败，请重新导出。');
    if (job.status !== 'succeeded') throw failure(409, 'EXPORT_NOT_READY', '导出尚未完成。');
    if (!job.expiresAt || job.expiresAt.getTime() <= Date.now()) {
      throw failure(410, 'EXPORT_EXPIRED', '下载已过期，请重新导出。');
    }
    const file = await open(artifactPath(job.id)).catch(() => {
      throw failure(410, 'EXPORT_EXPIRED', '文件已不可用，请重新导出。');
    });
    res.attachment(job.fileName);
    return new StreamableFile(file.createReadStream(), { type: 'application/zip', length: job.sizeBytes! });
  }
}
