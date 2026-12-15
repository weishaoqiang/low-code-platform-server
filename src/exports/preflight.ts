import { loadTemplate, TemplateError, type Document } from './template';

export interface Options {
  version: number;
  environmentId?: string;
  deploymentOrigin?: string;
}
interface Issue {
  code: string;
  severity: 'warning' | 'error';
  message: string;
  location?: Record<string, string>;
}
interface Node {
  id: string;
  kind: string;
  props: { src?: string };
  children: Node[];
}
interface Config {
  activeEnvironmentId: string;
  environments: { id: string }[];
  services: { id: string; targets: { environmentId: string; transport: string; baseUrl: string }[] }[];
  endpoints: { id: string; serviceId: string; headers: Parameter[]; query: Parameter[]; body: string; bearerVariable?: string }[];
}
interface Parameter { key: string; value: string }
const sensitive = /password|passwd|passphrase|token|authorization|cookie|secret|api[-_]?key|credential/i;
const variable = /^(?:Bearer\s+)?\{\{\s*[a-z_][\w.-]*\s*\}\}$/i;
function fixed(value: unknown, key = '', depth = 0): boolean {
  if (depth > 100) return true;
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([name, child]) => fixed(child, Array.isArray(value) ? key : name, depth + 1));
  }
  if (typeof value !== 'string') return sensitive.test(key) && typeof value === 'number';
  const text = value.trim();
  return Boolean(text && !variable.test(text) && (sensitive.test(key) ||
    /(?:^|\s)(?:Bearer|Basic)\s+\S+|eyJ[\w-]+\.[\w-]+\.[\w-]+|[?&](?:token|api[_-]?key|password|secret)=[^&]+/i.test(text)));
}
function fixedBody(body: string) {
  if (!body) return false;
  try { return fixed(JSON.parse(body)); }
  catch { return fixed(body) || /(?:password|token|secret|api[_-]?key)["']?\s*[:=]/i.test(body); }
}
function loopback(url: URL) {
  return /^(?:127\.|localhost\.?$|\[::1\]$|0\.0\.0\.0$)/i.test(url.hostname);
}

export async function inspect(document: Document, options: Options, version: string) {
  const issues: Issue[] = [];
  function error(code: string, message: string, location?: Issue['location']) {
    issues.push({ code, message, severity: 'error', location });
  }
  function warn(code: string, message: string, location?: Issue['location']) {
    issues.push({ code, message, severity: 'warning', location });
  }
  let snapshot: Document | undefined;
  try {
    if (!Array.isArray(document.pages) || !document.pages.length) {
      error('EMPTY_PROJECT', '请至少添加一个页面。');
    } else {
      const template = await loadTemplate(version);
      if (template.documentVersion !== document.version) throw new TemplateError('TEMPLATE_INCOMPATIBLE');
      const project = structuredClone(document) as Document & {
        pages: { id: string; root: Node }[]; apiConfig?: Config;
      };
      const used = template.adapter.apiEndpointUsages(project.pages);
      const config = project.apiConfig;
      const env = config?.environments.find(item => item.id === options.environmentId);
      if (!used.size) {
        delete project.apiConfig;
      } else if (!config || !env) {
        error('ENVIRONMENT_REQUIRED', '请选择项目中存在的发布环境。', { field: 'environmentId' });
      } else {
        config.activeEnvironmentId = env.id;
        config.environments = [env];
        config.endpoints = config.endpoints.filter(item => used.has(item.id));
        const serviceIds = new Set(config.endpoints.map(item => item.serviceId));
        config.services = config.services.filter(item => serviceIds.has(item.id));
        const origin = options.deploymentOrigin && new URL(options.deploymentOrigin);
        if (!origin) warn('DEPLOYMENT_ORIGIN_UNKNOWN', '请在部署站点验证 API 来源和跨域配置。');
        for (const service of config.services) {
          const location = { serviceId: service.id };
          service.targets = service.targets.filter(item => item.environmentId === env.id);
          const target = service.targets[0];
          if (!target) {
            error('TARGET_MISSING', '请为该服务配置发布地址。', location);
            continue;
          }
          if (target.transport === 'relay') error('DEV_RELAY_UNAVAILABLE', '请切换为发布可用的直连地址。', location);
          const url = new URL(target.baseUrl);
          if (url.username || url.password || fixed(target.baseUrl)) error('FIXED_CREDENTIAL', '请移除地址中的凭据。', location);
          if (origin && !loopback(origin) && loopback(url)) error('LOOPBACK_TARGET', '远程站点无法使用本机服务。', location);
          if (origin && origin.protocol === 'https:' && url.protocol === 'http:' && !loopback(url)) {
            error('MIXED_CONTENT', '请配置 HTTPS 业务服务。', location);
          }
          if (origin && origin.origin !== url.origin) warn('CORS_UNVERIFIED', '请验证业务服务允许部署来源。', location);
        }
        for (const endpoint of config.endpoints) {
          const field = (['headers', 'query'] as const).find(name =>
            endpoint[name].some(item => fixed(item.value, item.key))) ||
            (fixedBody(endpoint.body) ? 'body' : fixed(endpoint.bearerVariable) ? 'bearerVariable' : '');
          if (field) error('FIXED_CREDENTIAL', '请用运行时变量替换固定凭据。', {
            serviceId: endpoint.serviceId, endpointId: endpoint.id, field,
          });
        }
      }
      let bytes = 0;
      function visit(node: Node, pageId: string) {
        const path = node.props.src;
        if (node.kind === 'image' && path) {
          const location = { pageId, nodeId: node.id, field: 'src' };
          if (path.startsWith('/')) {
            const image = template.images.get(path);
            if (!image) error('ASSET_MISSING', '找不到图片，请重新选择资源。', location);
            else {
              bytes += image.length;
              if (bytes > 24 * 1024 * 1024) throw new TemplateError('EXPORT_TOO_LARGE');
              const mime = path.split('.').pop()!.toLowerCase().replace(/^jpg$/, 'jpeg');
              node.props.src = 'data:image/' + mime + ';base64,' + image.toString('base64');
            }
          } else if (/^https?:/i.test(path)) warn('EXTERNAL_ASSET', '外链图片需要目标站点可访问。', location);
        }
        for (const child of node.children) visit(child, pageId);
      }
      for (const page of project.pages) visit(page.root, page.id);
      if (!issues.some(issue => issue.severity === 'error')) {
        const { id, name, folders, pages, navigation, apiConfig } = project;
        snapshot = template.adapter.parseProject({ id, name, folders, pages, navigation, apiConfig, version: document.version });
        if (fixed(snapshot.pages) || fixed(snapshot.navigation)) {
          error('FIXED_CREDENTIAL', '请检查页面和导航中的固定凭据。');
        }
      }
    }
  } catch (cause) {
    error(cause instanceof TemplateError ? cause.message : 'TEMPLATE_INCOMPATIBLE',
      '请检查项目格式、资源大小及运行模板完整性。');
  }
  const report = {
    projectVersion: options.version, environmentId: options.environmentId, templateVersion: version,
    canExport: !!snapshot && !issues.some(issue => issue.severity === 'error'), issues,
  };
  return { report, snapshot };
}
