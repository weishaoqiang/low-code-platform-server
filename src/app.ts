import 'reflect-metadata';
import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import session from 'express-session';
import { AppConfig, AppConfigModule } from './appConfig';
import { AuthModule } from './auth/authModule';
import { AuthSessionStore, sessionCookieName, sessionCookieOptions } from './auth/authSession';

@Module({ imports: [AppConfigModule, AuthModule] })
class AppModule {}

const safeMethods = new Set(['GET', 'HEAD', 'OPTIONS']);

export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { abortOnError: false });
  const config = app.get(AppConfig);

  app.set('trust proxy', config.trustProxyHops);
  app.disable('x-powered-by');
  app.use('/auth', (_request: Request, response: Response, next: NextFunction) => {
    response.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use((request: Request, response: Response, next: NextFunction) => {
    // 同源浏览器写请求携带 Origin，来源不符时在创建会话前拒绝。
    if (!safeMethods.has(request.method) && request.get('Origin') !== config.origin) {
      response.status(403).json({ statusCode: 403, message: '请求来源不受信任' });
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

  return app;
}
