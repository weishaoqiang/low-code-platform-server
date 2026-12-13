import { BadRequestException, Injectable } from '@nestjs/common';
import { randomInt, timingSafeEqual } from 'node:crypto';
import type { SessionData } from 'express-session';

export type CaptchaScene = 'login' | 'register';

export interface CaptchaChallenge {
  code: string;
  scene: CaptchaScene;
  expiresAt: number;
}

const captchaTtlMs = 5 * 60_000;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function parseCaptchaScene(value: string | undefined): CaptchaScene {
  // 允许大小写和首尾空格差异，但必须明确是登录还是注册场景。
  const scene = value?.trim().toLowerCase();
  if (scene === 'login' || scene === 'register') {
    return scene;
  }
  throw new BadRequestException('验证码场景无效，scene 必须为 login 或 register');
}

@Injectable()
export class CaptchaService {
  create(session: SessionData, scene: CaptchaScene): string {
    const code = Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
    // 会话数据保存在服务端 PostgreSQL，验证码答案不会通过 Cookie 下发给浏览器。
    session.captcha = { code, scene, expiresAt: Date.now() + captchaTtlMs };
    return renderCaptcha(code);
  }

  verify(session: SessionData, scene: CaptchaScene, input: string): void {
    const challenge = session.captcha;
    // 每次校验都作废当前验证码，避免同一验证码被重复使用。
    delete session.captcha;
    const expected = challenge && challenge.scene === scene && challenge.expiresAt >= Date.now()
      ? Buffer.from(challenge.code)
      : undefined;
    const actual = Buffer.from(input.trim().toUpperCase());
    if (!expected || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      throw new BadRequestException('验证码错误或已过期，请刷新后重试');
    }
  }
}

function renderCaptcha(code: string): string {
  const width = 132;
  const height = 44;
  const characters = [...code].map((char, index) => {
    const x = 20 + index * 28 + randomInt(-3, 4);
    const y = 31 + randomInt(-3, 4);
    const angle = randomInt(-22, 23);
    const size = 27 + randomInt(-2, 3);
    const color = `hsl(${randomInt(0, 360)}, 55%, 35%)`;
    return `<text x="${x}" y="${y}" font-family="Arial, sans-serif" font-size="${size}" font-weight="700" fill="${color}" transform="rotate(${angle} ${x} ${y})">${char}</text>`;
  }).join('');
  const lines = Array.from({ length: 4 }, () => {
    const color = `hsl(${randomInt(0, 360)}, 60%, 60%)`;
    return `<line x1="${randomInt(0, width)}" y1="${randomInt(0, height)}" x2="${randomInt(0, width)}" y2="${randomInt(0, height)}" stroke="${color}" stroke-width="1"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="图形验证码"><rect width="${width}" height="${height}" fill="#f4f6f9"/>${lines}${characters}</svg>`;
}
