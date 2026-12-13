import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AppConfigModule } from '../appConfig';
import { DatabaseModule } from '../database';
import { AuthController } from './authController';
import { AuthGuard } from './authGuard';
import { AuthRateLimit } from './authRateLimit';
import { CaptchaService } from './captcha';
import { AuthService } from './authService';
import { AuthSessionStore } from './authSession';

@Module({
  imports: [AppConfigModule, DatabaseModule],
  controllers: [AuthController],
  providers: [AuthService, AuthSessionStore, AuthRateLimit, CaptchaService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [AuthSessionStore],
})
export class AuthModule {}
