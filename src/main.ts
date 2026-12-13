import 'dotenv/config';
import { Logger } from '@nestjs/common';
import { createApp } from './app';
import { AppConfig } from './appConfig';

async function bootstrap(): Promise<void> {
  const app = await createApp();
  app.enableShutdownHooks();
  try {
    await app.listen(app.get(AppConfig).port);
  } catch (error) {
    await app.close();
    throw error;
  }
}

void bootstrap().catch((error: unknown) => {
  new Logger('Bootstrap').error(error instanceof Error ? error.message : '服务启动失败');
  process.exitCode = 1;
});
