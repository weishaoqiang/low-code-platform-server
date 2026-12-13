import { Transform } from 'class-transformer';
import { IsEmail, IsString, Length, MaxLength } from 'class-validator';

class EmailDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim().toLowerCase() : value)
  @IsEmail({}, { message: '请输入有效的邮箱地址' })
  @MaxLength(254, { message: '邮箱不能超过 254 个字符' })
  email!: string;
}

class CaptchaDto extends EmailDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString({ message: '请输入验证码' })
  @Length(1, 8, { message: '验证码格式不正确' })
  captcha!: string;
}

export class RegisterDto extends CaptchaDto {
  // 不限制最小强度，仅保留 128 字符上限，避免超长密码拖慢 argon2 校验。
  @IsString({ message: '密码必须是字符串' })
  @Length(1, 128, { message: '请输入密码，最多 128 个字符' })
  password!: string;
}

export class LoginDto extends CaptchaDto {
  @IsString({ message: '密码必须是字符串' })
  @Length(1, 128, { message: '请输入密码，最多 128 个字符' })
  password!: string;
}
