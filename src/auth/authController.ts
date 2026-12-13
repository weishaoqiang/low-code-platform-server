import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { AppConfig } from '../appConfig';
import { LoginDto, RegisterDto } from './authDto';
import { CurrentUserId, PublicRoute } from './authGuard';
import { AuthRateLimit } from './authRateLimit';
import { AuthService, type AuthUser } from './authService';
import { sessionCookieName, sessionCookieOptions } from './authSession';
import { CaptchaService, parseCaptchaScene } from './captcha';

@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    private readonly auth: AuthService,
    private readonly rateLimit: AuthRateLimit,
    private readonly captcha: CaptchaService,
    private readonly config: AppConfig,
  ) {}

  @PublicRoute()
  @Get('captcha')
  async captchaImage(
    @Query('scene') scene: string | undefined,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.rateLimit.captcha(request.ip ?? 'unknown');
    const svg = this.captcha.create(request.session, parseCaptchaScene(scene));
    response.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    response.send(svg);
  }

  @PublicRoute()
  @Post('register')
  async register(@Body() credentials: RegisterDto, @Req() request: Request): Promise<AuthUser> {
    this.captcha.verify(request.session, 'register', credentials.captcha);
    await this.rateLimit.register(request.ip ?? 'unknown');
    const user = await this.auth.register(credentials);
    this.logger.log('注册成功');
    return user;
  }

  @PublicRoute()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  async login(@Body() credentials: LoginDto, @Req() request: Request): Promise<AuthUser> {
    this.captcha.verify(request.session, 'login', credentials.captcha);
    await this.rateLimit.login(request.ip ?? 'unknown', credentials.email);

    let user: AuthUser;
    try {
      user = await this.auth.login(credentials);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        this.logger.warn('登录失败');
      }
      throw error;
    }

    // 登录后使用新会话，等会话写入 PostgreSQL 成功后再返回。
    await new Promise<void>((resolve, reject) => {
      request.session.regenerate((error: unknown) => error ? reject(error) : resolve());
    });
    request.session.userId = user.userId;
    request.session.authenticatedAt = Date.now();
    await new Promise<void>((resolve, reject) => {
      request.session.save((error: unknown) => error ? reject(error) : resolve());
    });
    this.logger.log('登录成功');
    return user;
  }

  @Get('me')
  me(@CurrentUserId() userId: string): Promise<AuthUser> {
    return this.auth.me(userId);
  }

  @PublicRoute()
  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    if (request.session.userId) {
      await new Promise<void>((resolve, reject) => {
        request.session.destroy((error: unknown) => error ? reject(error) : resolve());
      });
      this.logger.log('退出成功');
    }
    response.clearCookie(sessionCookieName, sessionCookieOptions(this.config.secureCookie));
  }
}
