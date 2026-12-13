import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUserId } from '../auth/authGuard';
import {
  CreateProjectDto,
  DuplicateProjectDto,
  ListProjectsQueryDto,
  SaveProjectDocumentDto,
  UpdateProjectDto,
} from './projectsDto';
import type {
  ProjectDetail,
  ProjectList,
  ProjectStats,
  ProjectSummary,
  SaveProjectDocumentResult,
} from './projectsMapper';
import { ProjectsService } from './projectsService';

@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  list(@CurrentUserId() userId: string, @Query() query: ListProjectsQueryDto): Promise<ProjectList> {
    return this.projects.list(userId, query);
  }

  // stats 必须写在 :projectId 之前，否则会被当成项目 ID。
  @Get('stats')
  stats(@CurrentUserId() userId: string): Promise<ProjectStats> {
    return this.projects.stats(userId);
  }

  @Post()
  create(@CurrentUserId() userId: string, @Body() dto: CreateProjectDto): Promise<ProjectDetail> {
    return this.projects.create(userId, dto);
  }

  @Get(':projectId')
  detail(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ProjectDetail> {
    return this.projects.detail(userId, projectId);
  }

  @Put(':projectId/document')
  saveDocument(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: SaveProjectDocumentDto,
  ): Promise<SaveProjectDocumentResult> {
    return this.projects.saveDocument(userId, projectId, dto);
  }

  @Patch(':projectId')
  update(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: UpdateProjectDto,
  ): Promise<ProjectSummary> {
    return this.projects.update(userId, projectId, dto);
  }

  @Post(':projectId/duplicate')
  duplicate(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: DuplicateProjectDto,
  ): Promise<ProjectDetail> {
    return this.projects.duplicate(userId, projectId, dto);
  }

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<void> {
    return this.projects.remove(userId, projectId);
  }

  @Post(':projectId/restore')
  @HttpCode(HttpStatus.NO_CONTENT)
  restore(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<void> {
    return this.projects.restore(userId, projectId);
  }

  @Delete(':projectId/permanent')
  @HttpCode(HttpStatus.NO_CONTENT)
  permanentDelete(
    @CurrentUserId() userId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<void> {
    return this.projects.permanentDelete(userId, projectId);
  }
}
