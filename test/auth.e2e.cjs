const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { Pool } = require('pg');
const { createApp } = require('../dist/app');

test('邮箱注册和 PostgreSQL 会话', async (t) => {
  assert.ok(process.env.TEST_DATABASE_URL, '请使用已执行迁移的独立测试数据库设置 TEST_DATABASE_URL');
  const origin = 'http://localhost:3000';
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.APP_ORIGIN = origin;
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  process.env.SESSION_IDLE_MINUTES = '30';
  process.env.SESSION_MAX_HOURS = '24';
  process.env.NODE_ENV = 'test';
  process.env.TRUST_PROXY_HOPS = '0';

  const email = `test-${randomUUID()}@example.com`;
  const secondEmail = `second-${email}`;
  const password = 'test-password-long-enough';
  const credentials = { email, password };
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let address;
  let app;
  let user;
  let secondUser;
  let cookie;

  async function start() {
    app = await createApp();
    await app.listen(0, '127.0.0.1');
    address = await app.getUrl();
  }

  function request(path, { method = 'GET', body, sessionCookie, requestOrigin = origin } = {}) {
    const headers = {};
    if (requestOrigin) headers.Origin = requestOrigin;
    if (sessionCookie) headers.Cookie = sessionCookie;
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(`${address}/auth/${path}`, { method, headers, body: JSON.stringify(body) });
  }

  function sidFromCookie(sessionCookie) {
    const value = decodeURIComponent(sessionCookie.slice(sessionCookie.indexOf('=') + 1));
    return value.slice(2).split('.')[0];
  }

  async function fetchCaptcha(scene, sessionCookie) {
    const response = await request(`captcha?scene=${scene}`, { sessionCookie });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/);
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
    return { code, sessionCookie: cookie };
  }

  async function register(body = credentials, sessionCookie) {
    const captcha = await fetchCaptcha('register', sessionCookie);
    return request('register', {
      method: 'POST',
      body: { ...body, captcha: captcha.code },
      sessionCookie: captcha.sessionCookie,
    });
  }

  async function login(body = credentials, sessionCookie) {
    const captcha = await fetchCaptcha('login', sessionCookie);
    return request('login', {
      method: 'POST',
      body: { ...body, captcha: captcha.code },
      sessionCookie: captcha.sessionCookie,
    });
  }

  t.after(async () => {
    try {
      await app?.close();
      const userIds = [user?.userId, secondUser?.userId].filter(Boolean);
      await pool.query('DELETE FROM sessions WHERE sess->>\'userId\' = ANY($1::text[])', [userIds]);
      await pool.query('DELETE FROM users WHERE email IN ($1, $2)', [email, secondEmail]);
    } finally {
      await pool.end();
    }
  });
  await start();

  await t.test('拒绝非法注册和跨源写请求', async () => {
    const shortPassword = await request('register', { method: 'POST', body: { email, password: 'short' } });
    assert.equal(shortPassword.status, 400);
    const crossOrigin = await request('register', { method: 'POST', body: credentials, requestOrigin: 'http://other.example' });
    assert.equal(crossOrigin.status, 403);
    const missingOrigin = await request('login', { method: 'POST', body: credentials, requestOrigin: null });
    assert.equal(missingOrigin.status, 403);
    assert.equal((await request('me')).status, 401);
  });

  await t.test('登录和注册必须提交有效验证码', async () => {
    const missing = await request('register', { method: 'POST', body: credentials });
    assert.equal(missing.status, 400);

    const challenge = await fetchCaptcha('register');
    const wrongScene = await request('login', {
      method: 'POST',
      body: { ...credentials, captcha: challenge.code },
      sessionCookie: challenge.sessionCookie,
    });
    assert.equal(wrongScene.status, 400);

    const wrongCode = await request('register', {
      method: 'POST',
      body: { ...credentials, captcha: '0000' },
      sessionCookie: challenge.sessionCookie,
    });
    assert.equal(wrongCode.status, 400);

    const reused = await request('register', {
      method: 'POST',
      body: { ...credentials, captcha: challenge.code },
      sessionCookie: challenge.sessionCookie,
    });
    assert.equal(reused.status, 400);
  });

  await t.test('同一邮箱并发注册时只会创建一个用户', async () => {
    const [firstCaptcha, secondCaptcha] = await Promise.all([fetchCaptcha('register'), fetchCaptcha('register')]);
    const responses = await Promise.all([
      request('register', {
        method: 'POST',
        body: { ...credentials, captcha: firstCaptcha.code },
        sessionCookie: firstCaptcha.sessionCookie,
      }),
      request('register', {
        method: 'POST',
        body: { email: ` ${email.toUpperCase()} `, password, captcha: secondCaptcha.code },
        sessionCookie: secondCaptcha.sessionCookie,
      }),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409]);
    const created = responses.find(({ status }) => status === 201);
    const createdCookie = created.headers.get('set-cookie');
    if (createdCookie) {
      // 注册不会让验证码会话变成登录态。
      assert.equal((await request('me', { sessionCookie: createdCookie.split(';')[0] })).status, 401);
    }
    user = await created.json();
    assert.deepEqual(user, { userId: user.userId, email });
    assert.match(user.userId, /^[0-9a-f-]{36}$/);
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE user_id = $1', [user.userId]);
    assert.match(rows[0].password_hash, /^\$argon2id\$/);
  });

  await t.test('登录失败区分未注册和密码错误，成功登录后可查询当前用户', async () => {
    const unknownUser = await login({ email: `unknown-${email}`, password });
    const wrongPassword = await login({ email, password: 'wrong password' });
    assert.equal(unknownUser.status, 401);
    assert.equal(wrongPassword.status, 401);
    assert.equal((await unknownUser.json()).message, '该邮箱未注册，请先注册');
    assert.equal((await wrongPassword.json()).message, '密码错误');

    const response = await login({ email: email.toUpperCase(), password });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), user);
    const setCookie = response.headers.get('set-cookie');
    assert.match(setCookie, /; HttpOnly/i);
    assert.match(setCookie, /; SameSite=Lax/i);
    cookie = setCookie.split(';')[0];

    const me = await request('me', { sessionCookie: cookie });
    assert.equal(me.status, 200);
    assert.equal(me.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await me.json(), user);
  });

  await t.test('重启应用后仍可恢复会话，再次登录会轮换会话', async () => {
    await app.close();
    await start();
    assert.deepEqual(await (await request('me', { sessionCookie: cookie })).json(), user);
    const response = await login(credentials, cookie);
    assert.equal(response.status, 200);
    const newCookie = response.headers.get('set-cookie').split(';')[0];
    assert.notEqual(newCookie, cookie);
    assert.equal((await request('me', { sessionCookie: cookie })).status, 401);
    cookie = newCookie;
  });

  await t.test('两个用户持有各自的会话，身份以服务端会话为准', async () => {
    const body = { email: secondEmail, password };
    const created = await register(body);
    assert.equal(created.status, 201);
    secondUser = await created.json();
    const loggedIn = await login(body);
    assert.equal(loggedIn.status, 200);
    const secondCookie = loggedIn.headers.get('set-cookie').split(';')[0];
    const firstMe = await request(`me?userId=${secondUser.userId}`, { sessionCookie: cookie });
    assert.deepEqual(await firstMe.json(), user);
    const secondMe = await request('me', { sessionCookie: secondCookie });
    assert.deepEqual(await secondMe.json(), secondUser);
  });

  await t.test('拒绝超过绝对时限和超过闲置时限的会话', async () => {
    await pool.query(`
      UPDATE sessions SET sess = jsonb_set(sess::jsonb, '{authenticatedAt}', to_jsonb($2::bigint))::json
      WHERE sess->>'userId' = $1
    `, [user.userId, Date.now() - 25 * 3_600_000]);
    assert.equal((await request('me', { sessionCookie: cookie })).status, 401);

    const response = await login(credentials, cookie);
    assert.equal(response.status, 200);
    cookie = response.headers.get('set-cookie').split(';')[0];
    await pool.query("UPDATE sessions SET expire = '2000-01-01' WHERE sess->>'userId' = $1", [user.userId]);
    assert.equal((await request('me', { sessionCookie: cookie })).status, 401);
  });

  await t.test('退出会撤销旧会话，重复退出仍成功', async () => {
    const response = await login();
    assert.equal(response.status, 200);
    cookie = response.headers.get('set-cookie').split(';')[0];
    const logout = await request('logout', { method: 'POST', sessionCookie: cookie });
    assert.equal(logout.status, 204);
    assert.match(logout.headers.get('set-cookie'), /^sid=;/);
    assert.equal((await request('me', { sessionCookie: cookie })).status, 401);
    assert.equal((await request('logout', { method: 'POST', sessionCookie: cookie })).status, 204);
  });

  await t.test('邮箱大小写变体共享登录限额', async () => {
    const unknownEmail = `throttle-${email}`;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      assert.equal((await login({ email: unknownEmail, password })).status, 401);
    }
    assert.equal((await login({ email: unknownEmail.toUpperCase(), password })).status, 429);
  });
});
