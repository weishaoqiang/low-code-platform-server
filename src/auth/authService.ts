import { ConflictException, Injectable, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { DatabaseService } from '../database';
import { Prisma } from '../generated/prisma/client';
import { LoginDto, RegisterDto } from './authDto';

const userFields = { userId: true, email: true } as const;
const hashOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export interface AuthUser {
  userId: string;
  email: string;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyPasswordHash!: string;

  constructor(private readonly database: DatabaseService) {}

  async onModuleInit(): Promise<void> {
    this.dummyPasswordHash = await hash(randomBytes(32), hashOptions);
  }

  async register(credentials: RegisterDto): Promise<AuthUser> {
    const passwordHash = await hash(credentials.password, hashOptions);
    try {
      return await this.database.client.user.create({
        data: { email: credentials.email, passwordHash },
        select: userFields,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('该邮箱已注册');
      }
      throw error;
    }
  }

  async login(credentials: LoginDto): Promise<AuthUser> {
    const user = await this.database.client.user.findUnique({
      where: { email: credentials.email },
      select: { ...userFields, passwordHash: true },
    });
    // 对不存在的账号也做一次同等成本的校验，统一登录失败的表现。
    const matches = await verify(user?.passwordHash ?? this.dummyPasswordHash, credentials.password);
    if (!user || !matches) {
      throw new UnauthorizedException('邮箱或密码错误');
    }
    return { userId: user.userId, email: user.email };
  }

  async me(userId: string): Promise<AuthUser> {
    const user = await this.database.client.user.findUnique({ where: { userId }, select: userFields });
    if (!user) {
      throw new UnauthorizedException('请先登录');
    }
    return user;
  }
}
