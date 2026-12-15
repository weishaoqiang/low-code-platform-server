import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
import { PROJECT_ERROR_CODES } from './projects/projectsErrors';

/** 已实现的机器可读错误码，响应里已有的优先保留。 */
const knownErrorCodes = new Set<string>([
  ...Object.values(PROJECT_ERROR_CODES),
  'FORBIDDEN',
  'CONFLICT',
  'IDEMPOTENCY_CONFLICT',
  'TEMPLATE_CHANGED',
  'EXPORT_FAILED',
  'EXPORT_NOT_READY',
]);

/** 状态码到默认错误码的兜底映射。 */
const fallbackErrorCodes: Record<number, string> = {
  400: PROJECT_ERROR_CODES.INVALID_BODY,
  401: PROJECT_ERROR_CODES.UNAUTHORIZED,
  403: 'FORBIDDEN',
  404: PROJECT_ERROR_CODES.NOT_FOUND,
  409: 'CONFLICT',
  413: PROJECT_ERROR_CODES.DOCUMENT_TOO_LARGE,
};

/**
 * 给 HttpException 响应补齐机器可读 error 码，message 保持原样。
 * 显式指定的错误码（如 VERSION_CONFLICT）不会被覆盖。
 */
@Catch(HttpException)
export class ApiExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const status = exception.getStatus();
    const payload = exception.getResponse();
    const body: Record<string, unknown> =
      typeof payload === 'string' ? { message: payload } : { ...payload };

    const currentCode = typeof body.error === 'string' ? body.error : undefined;
    const errorCode = currentCode && knownErrorCodes.has(currentCode)
      ? currentCode
      : fallbackErrorCodes[status] ?? currentCode;

    response.status(status).json({
      statusCode: status,
      ...body,
      ...(errorCode ? { error: errorCode } : {}),
    });
  }
}
