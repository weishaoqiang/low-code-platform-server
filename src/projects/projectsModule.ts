import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database';
import { ProjectsController } from './projectsController';
import { ProjectsService } from './projectsService';

@Module({
  imports: [DatabaseModule],
  controllers: [ProjectsController],
  providers: [ProjectsService],
})
export class ProjectsModule {}
