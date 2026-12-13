import { Injectable, OnModuleDestroy } from '@nestjs/common';
import connectPgSimple from 'connect-pg-simple';
import session from 'express-session';
import { DatabaseService } from '../database';
import type { CaptchaChallenge } from './captcha';

declare module 'express-session' {
  interface SessionData {
    userId?: string;
    authenticatedAt?: number;
    captcha?: CaptchaChallenge;
  }
}

declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

export const sessionCookieName = 'sid';

export function sessionCookieOptions(secure: boolean) {
  return { path: '/', httpOnly: true, sameSite: 'lax' as const, secure };
}

const PostgresSessionStore = connectPgSimple(session);

@Injectable()
export class AuthSessionStore extends PostgresSessionStore implements OnModuleDestroy {
  constructor(database: DatabaseService) {
    super({ pool: database.pool, tableName: 'sessions' });
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }
}
