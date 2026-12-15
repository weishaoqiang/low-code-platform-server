import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import type { Prisma } from '../generated/prisma/client';

export const storage = resolve(process.env.EXPORT_STORAGE || '.exports');
const templates = join(storage, 'templates');
export const artifactDirectory = () => join(storage, process.env.NODE_ENV === 'test' ? 'test-artifacts' : 'artifacts');
export const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
export type Document = Prisma.JsonObject;
interface Adapter {
  parseProject(data: unknown): Document;
  apiEndpointUsages(pages: unknown): Map<string, Set<string>>;
  createZip(entries: { path: string; data: Uint8Array }[]): Blob;
}
export class TemplateError extends Error {}
export async function currentVersion() {
  const version = await readFile(join(templates, 'current'), 'utf8').catch(() => '');
  return /^[a-f0-9]{64}$/.test(version) ? version : '';
}

export async function loadTemplate(version: string) {
  if (!/^[a-f0-9]{64}$/.test(version)) throw new TemplateError('TEMPLATE_INCOMPATIBLE');
  const dir = join(templates, version);
  const read = (path: string) => readFile(join(dir, path)).catch(() => {
    throw new TemplateError('ASSET_MISSING');
  });
  const manifest = await read('manifest.json');
  if (sha(manifest) !== version) throw new TemplateError('ASSET_INTEGRITY_FAILED');
  const { entry, files, documentVersion } = JSON.parse(manifest.toString());
  const assets = new Map<string, Buffer>();
  const images = new Map<string, Buffer>();
  let total = 0;
  for (const file of files) {
    total += file.bytes;
    if (files.length > 2000 || total > 64 * 1024 * 1024) throw new TemplateError('EXPORT_TOO_LARGE');
    const bytes = await read(file.path);
    if (sha(bytes) !== file.sha256) throw new TemplateError('ASSET_INTEGRITY_FAILED');
    if (file.path.startsWith('images/')) images.set(file.path.slice(6), bytes);
    else assets.set(file.path, bytes);
  }
  const html = assets.get(entry)?.toString();
  if (!html?.includes('tenon-runtime') || !html.includes('</head>') || !assets.has('adapter.cjs')) {
    throw new TemplateError('TEMPLATE_INCOMPATIBLE');
  }
  assets.delete('adapter.cjs');
  assets.delete(entry);
  // 只加载构建流程发布、清单校验通过的本地适配器。
  const adapter: Adapter = require(join(dir, 'adapter.cjs'));
  return { assets, images, html, adapter, documentVersion };
}

export async function packageProject(snapshot: Document, projectVersion: number, templateVersion: string,
  template: Awaited<ReturnType<typeof loadTemplate>>) {
  const { assets, adapter, html } = template;
  const data = JSON.stringify(snapshot).replace(/</g, '\\u003c');
  assets.set('project.js', Buffer.from('window.__TENON_PROJECT__ = JSON.parse(' + JSON.stringify(data) + ');\n'));
  assets.set('index.html', Buffer.from(html.replace('</head>', '<script src="./project.js"></script></head>')));
  assets.set('部署说明.md', Buffer.from('# 静态站点\n\n完整解压后使用 HTTP 或 HTTPS 发布，保留目录结构。入口为 index.html。更新时先上传 assets，再更新入口和项目配置。请在目标站点验证业务 API 的跨域授权及登录。\n'));
  const files = Array.from(assets, ([path, bytes]) => ({ path, sizeBytes: bytes.length, sha256: sha(bytes) }));
  assets.set('manifest.json', Buffer.from(JSON.stringify({
    packageVersion: 1, documentVersion: snapshot.version, projectVersion, templateVersion,
    environmentId: (snapshot.apiConfig as Document | undefined)?.activeEnvironmentId,
    entry: 'index.html', files,
  }, null, 2)));
  const zip = adapter.createZip(Array.from(assets, ([path, data]) => ({ path, data })));
  if (zip.size > 64 * 1024 * 1024) throw new TemplateError('EXPORT_TOO_LARGE');
  return zip;
}
