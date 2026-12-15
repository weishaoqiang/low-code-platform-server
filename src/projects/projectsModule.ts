import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database';
import { ExportsController } from '../exports/controller';
import { ExportService } from '../exports/service';
import { ExportWorker } from '../exports/worker';
import { ProjectsController } from './projectsController';
import { ProjectsService } from './projectsService';

@Module({
  imports: [DatabaseModule],
  controllers: [ProjectsController, ExportsController],
  providers: [ProjectsService, ExportService, ExportWorker],
})
export class ProjectsModule {}
