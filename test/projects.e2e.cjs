const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { createApp } = require('../dist/app');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 构造结构合法的页面，避免用例依赖具体业务组件。 */
function makePage(index = 0) {
  return {
    id: randomUUID(),
    name: `页面${index + 1}`,
    position: { x: 0, y: index * 100 },
    root: { id: randomUUID(), kind: 'free', name: '页面根容器', props: {}, children: [] },
  };
}

/** 构造结构合法的项目文档。 */
function makeDocument(overrides = {}) {
  return {
    version: 1,
    id: randomUUID(),
    name: '测试项目',
    folders: [],
    pages: [makePage()],
    ...overrides,
  };
}

test('项目管理接口', async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, '请使用已执行迁移的独立测试数据库设置 TEST_DATABASE_URL');
  const origin = 'http://localhost:3000';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.SESSION_IDLE_MINUTES = '30';
  process.env.SESSION_MAX_HOURS = '24';
  process.env.NODE_ENV = 'test';
  process.env.TRUST_PROXY_HOPS = '0';

  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const app = await createApp();
  await app.listen(0, '127.0.0.1');
  const address = await app.getUrl();
  const emails = [];

  t.after(async () => {
    await app.close();
    if (emails.length > 0) {
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [emails]);
    }
    await pool.end();
  });

  /** 统一拼接请求地址并携带 Origin 与 Cookie。 */
  function api(path, { method = 'GET', body, cookie, requestOrigin = origin, key } = {}) {
    const headers = {};
    if (key) headers['Idempotency-Key'] = key;
    if (requestOrigin) headers.Origin = requestOrigin;
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(`${address}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  function sidFromCookie(sessionCookie) {
    const value = decodeURIComponent(sessionCookie.slice(sessionCookie.indexOf('=') + 1));
    return value.slice(2).split('.')[0];
  }

  /** 获取验证码并从服务端会话中读出答案。 */
  async function fetchCaptcha(scene, sessionCookie) {
    const response = await api(`/auth/captcha?scene=${scene}`, { cookie: sessionCookie });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie');
    const cookie = setCookie ? setCookie.split(';')[0] : sessionCookie;
    assert.ok(cookie, '验证码接口应建立会话 Cookie');
    // express-session 在响应结束后异步落库，这里短暂轮询，避免读到尚未写入的会话。
    const sid = sidFromCookie(cookie);
    let code;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { rows } = await pool.query(
        "SELECT sess->'captcha'->>'code' AS code FROM sessions WHERE sid = $1",
        [sid],
      );
      if (rows[0]?.code) {
        code = rows[0].code;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.ok(code, '验证码应写入服务端会话');
    return { code, cookie };
  }

  /** 注册后登录，返回可用的会话 Cookie。 */
  async function registerAndLogin(email) {
    const password = 'test-password-long-enough';
    const registerCaptcha = await fetchCaptcha('register');
    let response = await api('/auth/register', {
      method: 'POST',
      body: { email, password, captcha: registerCaptcha.code },
      cookie: registerCaptcha.cookie,
    });
    assert.equal(response.status, 201);
    emails.push(email);

    const loginCaptcha = await fetchCaptcha('login', registerCaptcha.cookie);
    response = await api('/auth/login', {
      method: 'POST',
      body: { email, password, captcha: loginCaptcha.code },
      cookie: loginCaptcha.cookie,
    });
    assert.equal(response.status, 200);
    const setCookie = response.headers.get('set-cookie');
    assert.ok(setCookie, '登录成功应返回会话 Cookie');
    const loginCookie = setCookie.split(';')[0];
    // 登录会轮换会话 ID，等待新会话落库后再继续，避免后续请求随机 401。
    const loginSid = sidFromCookie(loginCookie);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { rows } = await pool.query(
        "SELECT sess->>'userId' AS user_id FROM sessions WHERE sid = $1",
        [loginSid],
      );
      if (rows[0]?.user_id) {
        return loginCookie;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('登录会话未写入数据库');
  }

  let cookieA;
  let cookieB;
  let projectId;
  let secondProjectId;

  await t.test('未登录访问项目接口返回 401', async () => {
    const response = await api('/projects');
    assert.equal(response.status, 401);
  });

  await t.test('准备两个已登录用户', async () => {
    cookieA = await registerAndLogin(`projects-a-${randomUUID()}@example.com`);
    cookieB = await registerAndLogin(`projects-b-${randomUUID()}@example.com`);
  });

  await t.test('创建项目时强制文档 ID 与名称', async () => {
    const response = await api('/projects', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: '官网改版',
        description: '企业官网项目',
        document: makeDocument({ name: '旧名字', pages: [makePage(0), makePage(1)] }),
      },
    });
    assert.equal(response.status, 201);
    const project = await response.json();
    projectId = project.id;
    assert.match(project.id, uuidPattern);
    assert.equal(project.version, 1);
    assert.equal(project.pageCount, 2);
    assert.equal(project.document.id, project.id);
    assert.equal(project.document.name, '官网改版');
    assert.equal(project.deletedAt, null);

    const second = await api('/projects', {
      method: 'POST',
      cookie: cookieA,
      body: { name: '活动页', description: '双十一活动', document: makeDocument() },
    });
    assert.equal(second.status, 201);
    secondProjectId = (await second.json()).id;
  });

  await t.test('用户只能访问自己的项目', async () => {
    const otherDetail = await api(`/projects/${projectId}`, { cookie: cookieB });
    assert.equal(otherDetail.status, 404);

    const otherList = await (await api('/projects', { cookie: cookieB })).json();
    assert.equal(otherList.total, 0);
    assert.deepEqual(otherList.items, []);
  });

  await t.test('列表只返回摘要且支持搜索', async () => {
    const response = await api('/projects', { cookie: cookieA });
    assert.equal(response.status, 200);
    const list = await response.json();
    assert.equal(list.total, 2);
    assert.equal(list.items.some((item) => 'document' in item), false);

    const byName = await (await api(`/projects?keyword=${encodeURIComponent('官网')}`, { cookie: cookieA })).json();
    assert.deepEqual(byName.items.map((item) => item.id), [projectId]);

    const byDescription = await (await api(`/projects?keyword=${encodeURIComponent('双十一')}`, { cookie: cookieA })).json();
    assert.deepEqual(byDescription.items.map((item) => item.id), [secondProjectId]);
  });

  await t.test('收藏视图与统计', async () => {
    const response = await api(`/projects/${projectId}`, {
      method: 'PATCH',
      cookie: cookieA,
      body: { isFavorite: true },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).isFavorite, true);

    const favorites = await (await api('/projects?view=favorites', { cookie: cookieA })).json();
    assert.deepEqual(favorites.items.map((item) => item.id), [projectId]);

    const stats = await (await api('/projects/stats', { cookie: cookieA })).json();
    assert.deepEqual(stats, { all: 2, favorites: 1, trash: 0 });
  });

  await t.test('重命名递增版本并同步文档名称', async () => {
    const response = await api(`/projects/${projectId}`, {
      method: 'PATCH',
      cookie: cookieA,
      body: { name: '官网改版 2026' },
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).name, '官网改版 2026');

    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    assert.equal(detail.version, 2);
    assert.equal(detail.document.name, '官网改版 2026');
  });

  await t.test('保存文档自增版本、返回冲突版本号并强制覆盖文档 ID', async () => {
    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    const version = detail.version;

    const response = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: {
        document: { ...detail.document, pages: [makePage(0), makePage(1), makePage(2)] },
        version,
      },
    });
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.version, version + 1);
    assert.equal(saved.pageCount, 3);

    const conflict = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: detail.document, version },
    });
    assert.equal(conflict.status, 409);
    const conflictBody = await conflict.json();
    assert.equal(conflictBody.error, 'VERSION_CONFLICT');
    assert.equal(conflictBody.currentVersion, version + 1);

    // 用 409 返回的当前版本覆盖保存应当成功。
    const retry = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: detail.document, version: conflictBody.currentVersion },
    });
    assert.equal(retry.status, 200);
    const retried = await retry.json();

    // 文档 ID 与路径不一致时按路径强制覆盖，不拒绝请求。
    const mismatch = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: {
        document: { ...detail.document, id: randomUUID(), name: '伪造名称' },
        version: retried.version,
      },
    });
    assert.equal(mismatch.status, 200);
    const refreshed = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    assert.equal(refreshed.document.id, projectId);
    assert.equal(refreshed.document.name, '官网改版 2026');
  });

  await t.test('非法文档结构返回 422 与精确路径', async () => {
    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();

    const wrongSchema = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: { ...detail.document, version: 2 }, version: detail.version },
    });
    assert.equal(wrongSchema.status, 422);
    const wrongSchemaBody = await wrongSchema.json();
    assert.equal(wrongSchemaBody.error, 'INVALID_DOCUMENT');
    assert.equal(wrongSchemaBody.path, 'document.version');

    const missingRoot = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: {
        document: { ...detail.document, pages: [{ ...detail.document.pages[0], root: null }] },
        version: detail.version,
      },
    });
    assert.equal(missingRoot.status, 422);
    const missingRootBody = await missingRoot.json();
    assert.equal(missingRootBody.error, 'INVALID_DOCUMENT');
    assert.equal(missingRootBody.path, 'document.pages[0].root');

    const missingVersion = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: detail.document },
    });
    assert.equal(missingVersion.status, 400);
    assert.equal((await missingVersion.json()).error, 'INVALID_BODY');
  });

  await t.test('保存他人或回收站中的项目返回 404', async () => {
    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();

    const otherOwner = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieB,
      body: { document: detail.document, version: detail.version },
    });
    assert.equal(otherOwner.status, 404);
    assert.equal((await otherOwner.json()).error, 'NOT_FOUND');

    await api(`/projects/${secondProjectId}`, { method: 'DELETE', cookie: cookieA });
    const trashed = await api(`/projects/${secondProjectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: makeDocument(), version: 1 },
    });
    assert.equal(trashed.status, 404);
    await api(`/projects/${secondProjectId}/restore`, { method: 'POST', cookie: cookieA });
  });

  await t.test('并发相同版本保存只有一个成功', async () => {
    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    const body = { document: detail.document, version: detail.version };
    const responses = await Promise.all([
      api(`/projects/${projectId}/document`, { method: 'PUT', cookie: cookieA, body }),
      api(`/projects/${projectId}/document`, { method: 'PUT', cookie: cookieA, body }),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
  });

  await t.test('保存时使用项目行名称覆盖文档名称', async () => {
    const detail = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    const response = await api(`/projects/${projectId}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: { ...detail.document, name: '伪造名称' }, version: detail.version },
    });
    assert.equal(response.status, 200);

    const refreshed = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    assert.equal(refreshed.document.name, '官网改版 2026');
  });

  await t.test('复制项目生成独立副本', async () => {
    const original = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    const response = await api(`/projects/${projectId}/duplicate`, {
      method: 'POST',
      cookie: cookieA,
      body: {},
    });
    assert.equal(response.status, 201);
    const copy = await response.json();
    assert.notEqual(copy.id, projectId);
    assert.equal(copy.name, '官网改版 2026 副本');
    assert.equal(copy.document.id, copy.id);
    assert.equal(copy.document.name, copy.name);
    assert.deepEqual(copy.document.pages, original.document.pages);

    const saveCopy = await api(`/projects/${copy.id}/document`, {
      method: 'PUT',
      cookie: cookieA,
      body: { document: { ...copy.document, pages: [] }, version: copy.version },
    });
    assert.equal(saveCopy.status, 200);

    const refreshedOriginal = await (await api(`/projects/${projectId}`, { cookie: cookieA })).json();
    assert.equal(refreshedOriginal.pageCount, original.pageCount);
    assert.deepEqual(refreshedOriginal.document.pages, original.document.pages);
  });

  await t.test('回收站软删除、恢复与幂等删除', async () => {
    const remove = await api(`/projects/${secondProjectId}`, { method: 'DELETE', cookie: cookieA });
    assert.equal(remove.status, 204);

    const removeAgain = await api(`/projects/${secondProjectId}`, { method: 'DELETE', cookie: cookieA });
    assert.equal(removeAgain.status, 204, '重复删除应保持幂等');

    const all = await (await api('/projects', { cookie: cookieA })).json();
    assert.equal(all.items.some((item) => item.id === secondProjectId), false);

    const trash = await (await api('/projects?view=trash', { cookie: cookieA })).json();
    assert.deepEqual(trash.items.map((item) => item.id), [secondProjectId]);

    const restore = await api(`/projects/${secondProjectId}/restore`, { method: 'POST', cookie: cookieA });
    assert.equal(restore.status, 204);

    const restored = await (await api('/projects?view=trash', { cookie: cookieA })).json();
    assert.equal(restored.total, 0);
  });

  await t.test('彻底删除仅允许回收站项目', async () => {
    const conflict = await api(`/projects/${secondProjectId}/permanent`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    assert.equal(conflict.status, 409);

    await api(`/projects/${secondProjectId}`, { method: 'DELETE', cookie: cookieA });
    const permanent = await api(`/projects/${secondProjectId}/permanent`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    assert.equal(permanent.status, 204);
    assert.equal((await api(`/projects/${secondProjectId}`, { cookie: cookieA })).status, 404);

    const again = await api(`/projects/${secondProjectId}/permanent`, {
      method: 'DELETE',
      cookie: cookieA,
    });
    assert.equal(again.status, 404);
  });

  await t.test('导出任务固定快照、并发幂等、授权下载及过期', async (t) => {
    const { currentVersion } = require('../dist/exports/template');
    if (!await currentVersion()) return t.skip('需先运行 npm run export:template');
    const page = makePage();
    page.folderId = null;
    page.root.placement = null;
    page.root.width = 1280;
    page.root.height = 720;
    const document = makeDocument({ pages: [page] });
    const post = (path, body, key) => api(path, { cookie: cookieA, method: 'POST', body, key });
    const project = await (await post('/projects', { name: '中文快照', document })).json();
    const path = '/projects/' + project.id + '/exports';
    const report = await (await post(path + '/preflight', { version: 1 })).json();
    assert.equal(report.canExport, true, JSON.stringify(report));
    const body = { version: 1, templateVersion: report.templateVersion };
    const key = randomUUID();
    assert.equal((await post(path, body)).status, 400);
    assert.equal((await post(path + '/preflight', { version: 1, document })).status, 400);
    const empty = await (await post('/projects', {
      name: '空项目', document: makeDocument({ pages: [] }),
    })).json();
    const emptyPath = '/projects/' + empty.id + '/exports';
    const blocked = await post(emptyPath, body, randomUUID());
    assert.equal(blocked.status, 422);
    const problem = await blocked.json();
    assert.equal(problem.error, 'EXPORT_BLOCKED');
    assert.equal(problem.issues[0].code, 'EMPTY_PROJECT');
    const stale = await post(path, { ...body, templateVersion: 'old' }, randomUUID());
    assert.equal((await stale.json()).error, 'TEMPLATE_CHANGED');
    const [first, second] = await Promise.all([post(path, body, key), post(path, body, key)]);
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    const { id } = await first.json();
    assert.equal((await second.json()).id, id);
    const location = first.headers.get('location');
    assert.equal(location, path + '/' + id);
    page.name = '后续修改';
    const saved = await api('/projects/' + project.id + '/document', {
      method: 'PUT', cookie: cookieA, body: { document, version: 1 },
    });
    assert.equal(saved.status, 200);
    assert.equal((await (await post(path, body, key)).json()).id, id);
    assert.equal((await (await post(path, body, randomUUID())).json()).error, 'VERSION_CONFLICT');
    assert.equal((await (await post(path, { ...body, version: 2 }, key)).json()).error, 'IDEMPOTENCY_CONFLICT');
    const download = location + '/download';
    assert.equal((await api(download, { cookie: cookieB })).status, 404);
    assert.equal((await api(emptyPath + '/' + id, { cookie: cookieA })).status, 404);
    assert.equal((await api(location)).status, 401);
    let job;
    for (let n = 0; n < 100; n++) {
      job = await (await api(location, { cookie: cookieA })).json();
      if (['succeeded', 'failed'].includes(job.status)) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(job.status, 'succeeded', JSON.stringify(job));
    const result = await api(download, { cookie: cookieA });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('content-type'), 'application/zip');
    assert.match(result.headers.get('content-disposition'), /filename\*=UTF-8''/i);
    const zip = Buffer.from(await result.arrayBuffer());
    assert.equal(require('node:crypto').createHash('sha256').update(zip).digest('hex'), job.artifact.sha256);
    assert.equal(zip.length, job.artifact.sizeBytes);
    assert.ok(zip.includes('页面1') && !zip.includes('后续修改'));
    assert.ok(zip.includes('manifest.json') && !zip.includes('adapter.cjs'));
    assert.equal((await pool.query('UPDATE export_jobs SET "expiresAt" = $2 WHERE id = $1',
      [id, new Date(Date.now() - 60000)])).rowCount, 1);
    const expired = await (await api(location, { cookie: cookieA })).json();
    assert.equal(expired.artifact.downloadUrl, undefined, expired.artifact.expiresAt);
    assert.equal((await api(download, { cookie: cookieA })).status, 410);
    await api('/projects/' + project.id, { method: 'DELETE', cookie: cookieA });
    assert.equal((await api(location, { cookie: cookieA })).status, 404);
  });

  await t.test('非法项目 ID 返回 400', async () => {
    const response = await api('/projects/not-a-uuid', { cookie: cookieA });
    assert.equal(response.status, 400);
  });

  await t.test('超过 5MB 的文档返回 413', async () => {
    const response = await api('/projects', {
      method: 'POST',
      cookie: cookieA,
      body: {
        name: '超大项目',
        document: { pages: [], blob: 'x'.repeat(5 * 1024 * 1024) },
      },
    });
    assert.equal(response.status, 413);
    const body = await response.json();
    assert.equal(body.statusCode, 413);
    assert.equal(body.error, 'DOCUMENT_TOO_LARGE');
  });
});
