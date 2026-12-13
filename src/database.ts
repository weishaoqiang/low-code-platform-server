import { Injectable, Logger, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { AppConfig, AppConfigModule } from './appConfig';
import { PrismaClient } from './generated/prisma/client';

@Injectable()
export class DatabaseService implements OnModuleInit, OnApplicationShutdown {
  readonly pool: Pool;
  readonly client: PrismaClient;

  constructor(config: AppConfig) {
    const logger = new Logger(DatabaseService.name);
    this.pool = new Pool({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 });
    this.pool.on('error', () => logger.error('PostgreSQL 空闲连接异常'));
    this.client = new PrismaClient({ adapter: new PrismaPg(this.pool) });
  }

  async onModuleInit(): Promise<void> {
    await this.pool.query('SELECT 1');
    await this.client.$connect();
  }

  async onApplicationShutdown(): Promise<void> {
    try {
      await this.client.$disconnect();
    } finally {
      await this.pool.end();
    }
  }
}

@Module({ imports: [AppConfigModule], providers: [DatabaseService], exports: [DatabaseService] })
export class DatabaseModule {}
