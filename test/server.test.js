const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp, escapeHtml, isSafeUrl, render } = require('../server');

class FakePool {
  constructor() {
    this.schemaInitialized = false;
    this.schemaInitCalls = 0;
    this.failNextSchema = false;
    this.rows = [];
    this.nextId = 1;
  }

  async query(sql, params = []) {
    const normalized = sql.trim();
    if (normalized.startsWith('CREATE TABLE IF NOT EXISTS links')) {
      this.schemaInitCalls += 1;
      if (this.failNextSchema) {
        this.failNextSchema = false;
        throw new Error('ECONNREFUSED');
      }
      this.schemaInitialized = true;
      return { rows: [] };
    }
    if (!this.schemaInitialized) {
      throw new Error('relation "links" does not exist');
    }
    if (normalized.startsWith('INSERT INTO links')) {
      const [url, note] = params;
      this.rows.push({
        id: this.nextId++,
        url,
        note,
        created_at: new Date(),
      });
      return { rows: [] };
    }
    if (normalized.startsWith('SELECT url, note, created_at FROM links')) {
      assert.match(normalized, /ORDER BY created_at DESC,\s*id DESC LIMIT \$1/i);
      const limit = params[0];
      const sorted = [...this.rows].sort((a, b) => {
        const diff = b.created_at.getTime() - a.created_at.getTime();
        return diff !== 0 ? diff : b.id - a.id;
      });
      return { rows: sorted.slice(0, limit) };
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }
}

function request(port, method, reqPath, body = null) {
  return new Promise((resolve, reject) => {
    const headers = body !== null
      ? {
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': Buffer.byteLength(body),
        }
      : {};
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

test('escapeHtml escapes special HTML characters', () => {
  assert.equal(
    escapeHtml(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
  );
});

test('isSafeUrl allows only http and https URLs', () => {
  assert.equal(isSafeUrl('https://example.com/path?a=1'), true);
  assert.equal(isSafeUrl('http://localhost:8080'), true);
  assert.equal(isSafeUrl('javascript:alert(1)'), false);
  assert.equal(isSafeUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeUrl('not-a-url'), false);
  assert.equal(isSafeUrl(''), false);
});

test('render escapes HTML and neutralizes unsafe stored URLs', () => {
  const html = render([
    {
      url: 'javascript:alert(1)',
      note: '<b>bold</b>',
      created_at: new Date('2026-12-25T00:00:00.000Z'),
    },
  ]);
  assert.match(html, /href="#"/);
  assert.match(html, /&lt;b&gt;bold&lt;\/b&gt;/);
  assert.doesNotMatch(html, /href="javascript:/);
});

test('HTTP endpoints enforce validation, newest-first ordering, 20-link cap, and idempotent schema init', async () => {
  const pool = new FakePool();
  pool.failNextSchema = true;
  const { server } = createApp(pool, { host: '127.0.0.1', port: 0, pageSize: 20 });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    // Health check works even before DB schema succeeds
    const health = await request(port, 'GET', '/healthz');
    assert.equal(health.status, 200);
    assert.equal(health.body, 'ok');

    // First DB hit fails transiently; subsequent request retries schema init cleanly
    const failedHome = await request(port, 'GET', '/');
    assert.equal(failedHome.status, 500);

    const okHome = await request(port, 'GET', '/');
    assert.equal(okHome.status, 200);
    assert.equal(pool.schemaInitCalls, 2);

    // Reject unsafe and invalid URLs
    const jsRes = await request(port, 'POST', '/links', 'url=javascript%3Avoid(0)&note=xss');
    assert.equal(jsRes.status, 400);

    const badRes = await request(port, 'POST', '/links', 'url=invalid-url&note=bad');
    assert.equal(badRes.status, 400);

    // Accept valid submission with HTML characters in note
    const goodRes = await request(
      port,
      'POST',
      '/links',
      'url=https%3A%2F%2Fexample.com%2Ffirst&note=%3Cscript%3Ealert(1)%3C%2Fscript%3E',
    );
    assert.equal(goodRes.status, 303);
    assert.equal(goodRes.headers.location, '/');

    // Schema init is memoized after first success
    assert.equal(pool.schemaInitCalls, 2);

    // Insert 24 more links with identical timestamp to verify id DESC tie-break and 20-link cap
    const fixedTime = new Date('2026-12-25T10:00:00.000Z');
    pool.rows = [];
    pool.nextId = 1;
    for (let i = 1; i <= 25; i += 1) {
      pool.rows.push({
        id: pool.nextId++,
        url: `https://example.com/item-${i}`,
        note: `Note <${i}>`,
        created_at: fixedTime,
      });
    }

    const page = await request(port, 'GET', '/');
    assert.equal(page.status, 200);
    const listItems = page.body.match(/<li>/g) || [];
    assert.equal(listItems.length, 20);
    const pos25 = page.body.indexOf('https://example.com/item-25');
    const pos6 = page.body.indexOf('https://example.com/item-6');
    assert.ok(pos25 !== -1 && pos6 !== -1 && pos25 < pos6, 'Newest link should appear before older links');
    assert.equal(page.body.includes('https://example.com/item-5'), false, 'Only 20 newest links should be shown');
    assert.equal(page.body.includes('Note &lt;25&gt;'), true, 'HTML in notes must be escaped');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HTTP routing matches parsed URL pathname with query parameters and preserves 404/method checks', async () => {
  const pool = new FakePool();
  const { server } = createApp(pool, { host: '127.0.0.1', port: 0, pageSize: 20 });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const postWithQuery = await request(
      port,
      'POST',
      '/links?utm_source=chatgpt.com',
      'url=https%3A%2F%2Fexample.com%2Fquery&note=Works',
    );
    assert.equal(postWithQuery.status, 303);
    assert.equal(postWithQuery.headers.location, '/');

    const root = await request(port, 'GET', '/');
    assert.equal(root.status, 200);
    assert.match(root.headers['content-type'], /^text\/html/);
    assert.equal(root.body.includes('https://example.com/query'), true);

    const rootWithQuery = await request(port, 'GET', '/?utm_source=chatgpt.com');
    assert.equal(rootWithQuery.status, 200);
    assert.match(rootWithQuery.headers['content-type'], /^text\/html/);
    assert.equal(rootWithQuery.body, root.body);

    const healthWithQuery = await request(port, 'GET', '/healthz?check=1');
    assert.equal(healthWithQuery.status, 200);
    assert.equal(healthWithQuery.body, 'ok');

    for (const [method, reqPath] of [
      ['GET', '/unknown'],
      ['GET', '/unknown?utm_source=chatgpt.com'],
      ['POST', '/'],
      ['POST', '/?utm_source=chatgpt.com'],
      ['GET', '/links'],
      ['POST', '/healthz?check=1'],
    ]) {
      const res = await request(port, method, reqPath);
      assert.equal(res.status, 404, `${method} ${reqPath} should return 404`);
      assert.equal(res.body, 'Not found');
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
