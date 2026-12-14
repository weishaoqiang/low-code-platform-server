import { invalidProjectDocument } from './projectsErrors';

/** 文档 schema 版本，与接口并发 version 无关。 */
const documentSchemaVersion = 1;
/** 页面数量上限，防止单项目无限膨胀。 */
const maxPages = 500;
/** 节点嵌套深度上限，防止递归校验栈溢出。 */
const maxNodeDepth = 64;
/** 单项目节点总数上限，防止恶意构造超大文档。 */
const maxNodes = 20_000;

/** 文档校验结果，顺带给出页数供保存时写入 page_count。 */
export interface ProjectDocumentValidation {
  pageCount: number;
}

/**
 * 校验项目文档结构，服务端独立实现，不信任前端输入。
 * 校验通过返回页数，失败抛出 422 INVALID_DOCUMENT。
 */
export function validateProjectDocument(document: Record<string, unknown>): ProjectDocumentValidation {
  if (document.version !== documentSchemaVersion) {
    throw invalidProjectDocument('document.version', `version 必须为 ${documentSchemaVersion}`);
  }

  const pages = document.pages;
  if (!Array.isArray(pages)) {
    throw invalidProjectDocument('document.pages', 'pages 必须是数组');
  }
  if (pages.length > maxPages) {
    throw invalidProjectDocument('document.pages', `页面数量不能超过 ${maxPages}`);
  }

  // 节点总数跨页面共享一个预算，避免逐页校验时绕过上限。
  const nodeBudget = { total: 0 };
  pages.forEach((page, index) => {
    validatePage(page, `document.pages[${index}]`, nodeBudget);
  });
  return { pageCount: pages.length };
}

/** 校验单个页面：标识、位置与根节点。 */
function validatePage(page: unknown, path: string, nodeBudget: { total: number }): void {
  const record = asPlainObject(page, path);
  expectNonEmptyString(record.id, `${path}.id`);
  expectNonEmptyString(record.name, `${path}.name`);

  const position = asPlainObject(record.position, `${path}.position`);
  if (typeof position.x !== 'number' || typeof position.y !== 'number') {
    throw invalidProjectDocument(`${path}.position`, 'position.x 与 position.y 必须是数字');
  }

  validateNode(record.root, `${path}.root`, 1, nodeBudget);
}

/** 递归校验编辑器节点树。 */
function validateNode(node: unknown, path: string, depth: number, nodeBudget: { total: number }): void {
  if (depth > maxNodeDepth) {
    throw invalidProjectDocument(path, `节点嵌套深度不能超过 ${maxNodeDepth}`);
  }
  nodeBudget.total += 1;
  if (nodeBudget.total > maxNodes) {
    throw invalidProjectDocument(path, `项目节点总数不能超过 ${maxNodes}`);
  }

  const record = asPlainObject(node, path);
  expectNonEmptyString(record.id, `${path}.id`);
  expectNonEmptyString(record.kind, `${path}.kind`);

  if (record.props !== undefined) {
    asPlainObject(record.props, `${path}.props`);
  }

  if (record.children === undefined) {
    return;
  }
  if (!Array.isArray(record.children)) {
    throw invalidProjectDocument(`${path}.children`, 'children 必须是数组');
  }
  record.children.forEach((child, index) => {
    validateNode(child, `${path}.children[${index}]`, depth + 1, nodeBudget);
  });
}

/** 校验值是否为普通对象，数组和 null 都不接受。 */
function asPlainObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidProjectDocument(path, '必须是对象');
  }
  return value as Record<string, unknown>;
}

/** 校验值是否为非空字符串。 */
function expectNonEmptyString(value: unknown, path: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidProjectDocument(path, '必须是非空字符串');
  }
}
