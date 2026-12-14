import { HttpException, HttpStatus } from '@nestjs/common';

/** 项目接口对前端暴露的机器可读错误码。 */
export const PROJECT_ERROR_CODES = {
  INVALID_BODY: 'INVALID_BODY',
  UNAUTHORIZED: 'UNAUTHORIZED',
  NOT_FOUND: 'NOT_FOUND',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  DOCUMENT_TOO_LARGE: 'DOCUMENT_TOO_LARGE',
  INVALID_DOCUMENT: 'INVALID_DOCUMENT',
} as const;

/** 项目不存在、非属主或已进回收站，统一 404 避免泄露项目是否存在。 */
export function projectNotFound(): HttpException {
  return new HttpException(
    {
      statusCode: HttpStatus.NOT_FOUND,
      error: PROJECT_ERROR_CODES.NOT_FOUND,
      message: '项目不存在或已删除',
    },
    HttpStatus.NOT_FOUND,
  );
}

/** 版本冲突，额外返回当前版本号供前端覆盖重试。 */
export function projectVersionConflict(currentVersion: number): HttpException {
  return new HttpException(
    {
      statusCode: HttpStatus.CONFLICT,
      error: PROJECT_ERROR_CODES.VERSION_CONFLICT,
      message: `项目已在其他窗口保存，当前版本为 ${currentVersion}`,
      currentVersion,
    },
    HttpStatus.CONFLICT,
  );
}

/** 文档结构非法，path 指出具体出错位置。 */
export function invalidProjectDocument(path: string, reason: string): HttpException {
  return new HttpException(
    {
      statusCode: 422,
      error: PROJECT_ERROR_CODES.INVALID_DOCUMENT,
      message: `项目文档结构不合法：${reason}`,
      path,
    },
    422,
  );
}
