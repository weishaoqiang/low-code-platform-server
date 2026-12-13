import { Injectable, Module } from '@nestjs/common';

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`缺少环境变量 ${name}`);
  }
  return value;
}

function integer(name: string, defaultValue: number, min: number, max: number): number {
  const rawValue = process.env[name];
  if (rawValue === undefined) {
    return defaultValue;
  }
  const value = Number(rawValue);
  if (!/^\d+$/.test(rawValue) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} 必须是 ${min} 到 ${max} 之间的整数`);
  }
  return value;
}

@Injectable()
export class AppConfig {
  readonly databaseUrl = required('DATABASE_URL');
  readonly sessionSecret = required('SESSION_SECRET');
  readonly port = integer('PORT', 3000, 1, 65535);
  readonly trustProxyHops = integer('TRUST_PROXY_HOPS', 0, 0, 10);
  readonly idleTimeoutMs = integer('SESSION_IDLE_MINUTES', 30, 1, 1440) * 60_000;
  readonly maxSessionAgeMs = integer('SESSION_MAX_HOURS', 24, 1, 168) * 3_600_000;
  readonly origin: string;
  readonly secureCookie: boolean;

  constructor() {
    const origin = required('APP_ORIGIN');
    const url = new URL(origin);
    if (origin !== url.origin || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('APP_ORIGIN 必须是完整的浏览器来源，例如 http://localhost:3000');
    }
    this.origin = url.origin;
    this.secureCookie = url.protocol === 'https:';

    if (process.env.NODE_ENV === 'production' && !this.secureCookie) {
      throw new Error('生产环境的 APP_ORIGIN 必须使用 HTTPS');
    }
    if (Buffer.byteLength(this.sessionSecret) < 32 || this.sessionSecret.startsWith('replace-with-')) {
      throw new Error('SESSION_SECRET 必须使用随机生成的值，至少 32 字节');
    }
    if (this.idleTimeoutMs > this.maxSessionAgeMs) {
      throw new Error('会话闲置时限必须小于或等于会话最长时限');
    }
  }
}

@Module({ providers: [AppConfig], exports: [AppConfig] })
export class AppConfigModule {}
