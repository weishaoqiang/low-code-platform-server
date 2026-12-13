import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppConfig } from '../appConfig';

const publicRouteMetadata = Symbol('publicRoute');

export const PublicRoute = () => SetMetadata(publicRouteMetadata, true);

export const CurrentUserId = createParamDecorator((_data: unknown, context: ExecutionContext): string => {
  const { userId } = context.switchToHttp().getRequest<Request>();
  if (!userId) {
    throw new UnauthorizedException('请先登录');
  }
  return userId;
});

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly config: AppConfig) {}

  canActivate(context: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride(publicRouteMetadata, [context.getHandler(), context.getClass()])) {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request>();
    const session = request.session;
    // Cookie 可随活动续期，绝对时限始终从本次登录起算。
    if (!session?.userId || !session.authenticatedAt ||
        Date.now() >= session.authenticatedAt + this.config.maxSessionAgeMs) {
      throw new UnauthorizedException('请先登录');
    }

    request.userId = session.userId;
    return true;
  }
}
