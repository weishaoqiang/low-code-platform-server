import { HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { AppConfig } from '../appConfig';
import { DatabaseService } from '../database';

const windowSeconds = 15 * 60;

@Injectable()
export class AuthRateLimit implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthRateLimit.name);
  private cleanupTimer?: NodeJS.Timeout;

  constructor(private readonly database: DatabaseService, private readonly config: AppConfig) {}

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      void this.database.client.authRateLimit.deleteMany({ where: { expiresAt: { lte: new Date() } } })
        .catch(() => this.logger.warn('清理过期认证限流记录失败'));
    }, windowSeconds * 1000).unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.cleanupTimer);
  }

  async register(ip: string): Promise<void> {
    await this.consume('registerIp', ip, 20);
  }

  async captcha(ip: string): Promise<void> {
    await this.consume('captchaIp', ip, 60);
  }

  async login(ip: string, email: string): Promise<void> {
    await this.consume('loginIp', ip, 60);
    await this.consume('loginAccount', email, 10);
  }

  private async consume(scope: string, value: string, limit: number): Promise<void> {
    const key = createHmac('sha256', this.config.sessionSecret).update(`${scope}:${value}`).digest('hex');
    // 在 PostgreSQL 内原子更新计数，多个服务实例共享同一个限流窗口。
    const rows = await this.database.client.$queryRaw<{ attempts: number }[]>`
      INSERT INTO "auth_rate_limits" ("key", "attempts", "expires_at")
      VALUES (${key}, 1, CURRENT_TIMESTAMP + make_interval(secs => ${windowSeconds}::int))
      ON CONFLICT ("key") DO UPDATE SET
        "attempts" = CASE WHEN "auth_rate_limits"."expires_at" <= CURRENT_TIMESTAMP
                          THEN 1 ELSE "auth_rate_limits"."attempts" + 1 END,
        "expires_at" = CASE WHEN "auth_rate_limits"."expires_at" <= CURRENT_TIMESTAMP
                            THEN EXCLUDED."expires_at" ELSE "auth_rate_limits"."expires_at" END
      WHERE "auth_rate_limits"."expires_at" <= CURRENT_TIMESTAMP
         OR "auth_rate_limits"."attempts" < ${limit}
      RETURNING "attempts"
    `;

    if (!rows.length) {
      throw new HttpException('请求过于频繁，请稍后再试', HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
