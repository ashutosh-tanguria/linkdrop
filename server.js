const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Pool } = require('pg');
const config = require('./config');

const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

function isSafeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function render(links) {
  const items = links
    .map((l) => `<li><a href="${isSafeUrl(l.url) ? escapeHtml(l.url) : '#'}">${escapeHtml(l.url)}</a><p>${escapeHtml(l.note)}</p><time>${l.created_at.toISOString()}</time></li>`)
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>linkdrop</title>
<style>
  body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:#0f172a}
  form{display:grid;gap:8px;margin-bottom:32px}
  input,textarea,button{font:inherit;padding:8px}
  li{margin-bottom:16px}
  li p{margin:4px 0}
  time{color:#64748b;font-size:13px}
</style>
</head>
<body>
<h1>linkdrop</h1>
<form method="post" action="/links">
  <input name="url" type="url" placeholder="https://..." required>
  <textarea name="note" rows="2" placeholder="Why it is worth reading"></textarea>
  <button type="submit">Drop it</button>
</form>
<ol>
${items}
</ol>
</body>
</html>`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (body.length > 10_000) {
        tooLarge = true;
        const err = new Error('Request body too large.');
        err.statusCode = 413;
        req.destroy();
        reject(err);
      }
    });
    req.on('end', () => {
      if (!tooLarge) resolve(new URLSearchParams(body));
    });
    req.on('error', (err) => {
      if (!tooLarge) reject(err);
    });
  });
}

function createApp(pool, appConfig = config) {
  let schemaReadyPromise = null;

  function ensureSchema() {
    if (!schemaReadyPromise) {
      schemaReadyPromise = pool.query(SCHEMA_SQL).catch((err) => {
        schemaReadyPromise = null;
        throw err;
      });
    }
    return schemaReadyPromise;
  }

  async function listLinks() {
    await ensureSchema();
    const { rows } = await pool.query(
      'SELECT url, note, created_at FROM links ORDER BY created_at DESC, id DESC LIMIT $1',
      [appConfig.pageSize],
    );
    return rows;
  }

  async function addLink(url, note) {
    await ensureSchema();
    await pool.query('INSERT INTO links (url, note) VALUES ($1, $2)', [url, note]);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url || '/', 'http://localhost');

      if (req.method === 'GET' && pathname === '/healthz') {
        res.writeHead(200, { 'content-type': 'text/plain' });
        return res.end('ok');
      }
      if (req.method === 'GET' && pathname === '/') {
        const links = await listLinks();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(render(links));
      }
      if (req.method === 'POST' && pathname === '/links') {
        const form = await readBody(req);
        const url = (form.get('url') || '').trim();
        const note = (form.get('note') || '').trim();
        if (!isSafeUrl(url)) {
          res.writeHead(400, { 'content-type': 'text/plain' });
          return res.end('A valid HTTP or HTTPS URL is required.');
        }
        await addLink(url, note);
        res.writeHead(303, { location: '/' });
        return res.end();
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    } catch (err) {
      if (err && err.statusCode === 413) {
        res.writeHead(413, { 'content-type': 'text/plain' });
        return res.end('Request body too large.');
      }
      console.error(err);
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Something went wrong.');
    }
  });

  return { server, ensureSchema, listLinks, addLink };
}

if (require.main === module) {
  const pool = new Pool({ connectionString: config.databaseUrl, max: 5 });
  const { server, ensureSchema } = createApp(pool, config);

  ensureSchema().catch((err) => {
    console.error('Deferred schema initialization failed at startup:', err.message);
  });

  server.listen(config.port, config.host, () => {
    console.log(`linkdrop listening on http://${config.host}:${config.port}`);
  });

  process.on('SIGTERM', () => {
    server.close(() => pool.end().then(() => process.exit(0)));
  });
}

module.exports = { createApp, escapeHtml, isSafeUrl, render, SCHEMA_SQL };
