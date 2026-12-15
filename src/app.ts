import 'reflect-metadata';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ErrorRequestHandler, NextFunction, Request, Response } from 'express';
import session from 'express-session';
import { ApiExceptionFilter } from './apiExceptionFilter';
import { AppConfig, AppConfigModule } from './appConfig';
import { AuthModule } from './auth/authModule';
import { AuthSessionStore, sessionCookieName, sessionCookieOptions } from './auth/authSession';
import { ProjectsModule } from './projects/projectsModule';

@Module({ imports: [AppConfigModule, AuthModule, ProjectsModule] })
class AppModule {}

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
/** 项目文档包含完整页面结构，单独放宽 JSON 请求体上限。 */
const jsonBodyLimit = '5mb';

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false,
    bodyParser: false,
  });
  const config = app.get(AppConfig);

  app.set('trust proxy', config.trustProxyHops);
  app.disable('x-powered-by');
  const isDevelopment = process.env.NODE_ENV === 'development';
  if (isDevelopment) {
    // 携带会话 Cookie 时，浏览器要求返回具体的请求来源。
    app.enableCors({ origin: true, credentials: true, exposedHeaders: ['Location', 'Retry-After', 'Content-Disposition'] });
  }
  app.useBodyParser('json', { limit: jsonBodyLimit });
  // body-parser 的超限错误不是 HttpException，需要显式转换成 413。
  app.use(((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (isPayloadTooLarge(error)) {
      response.status(413).json({ statusCode: 413, error: 'DOCUMENT_TOO_LARGE', message: '项目文档超过大小限制' });
      return;
    }
    next(error);
  }) as ErrorRequestHandler);
  app.use('/auth', (_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use((request: Request, response: Response, next: NextFunction) => {
    // 同源浏览器写请求携带 Origin，来源不符时在创建会话前拒绝。
    if (!isDevelopment && !safeMethods.has(request.method) && request.get('Origin') !== config.origin) {
      response.status(403).json({ statusCode: 403, error: 'FORBIDDEN', message: '请求来源不受信任' });
      return;
    }
    next();
  });
  app.use(session({
    name: sessionCookieName,
    secret: config.sessionSecret,
    store: app.get(AuthSessionStore),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: { ...sessionCookieOptions(config.secureCookie), maxAge: config.idleTimeoutMs },
  }));
  app.useGlobalPipes(new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }));
  // 统一补齐机器可读错误码，前端按 error 分支处理，message 保持可展示。
  app.useGlobalFilters(new ApiExceptionFilter());

  return app;
}

/** 识别 body-parser 抛出的请求体超限错误。 */
function isPayloadTooLarge(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const { type, status } = error as { type?: unknown; status?: unknown };
  return type === 'entity.too.large' || status === 413;
}
