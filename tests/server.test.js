'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createServer } = require('../server/index');
const { rewriteHtml } = require('../server/proxy');
const { findDevbrowserDir, isDevbrowserDir } = require('../server/locate');

function startHttpServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function closeHttpServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('DevBrowser Full-Stack Proxy, Response Capture, Edit, Breakpoint, Source & Cookie tests', async (t) => {
  // Mock upstream website server
  let lastUpstreamHeaders = null;
  const upstream = http.createServer((req, res) => {
    lastUpstreamHeaders = req.headers;
    if (req.url === '/page') {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'",
        'set-cookie': 'session_id=abc123; Path=/; HttpOnly',
      });
      res.end(`<!DOCTYPE html>
<html>
<head><title>Mock Desktop Site</title></head>
<body>
  <h1>Hello Upstream</h1>
  <a href="/next">Next Page</a>
  <script src="/app.js"></script>
</body>
</html>`);
      return;
    }
    if (req.url === '/api/data') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, msg: 'original-json' }));
      return;
    }
    if (req.url === '/check-cookie') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cookie: req.headers.cookie || '' }));
      return;
    }
    if (req.url === '/app/test') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cookie: req.headers.cookie || '' }));
      return;
    }
    if (req.url === '/apple') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ cookie: req.headers.cookie || '' }));
      return;
    }
    if (req.url === '/expire-cookie') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'set-cookie': 'session_id=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
      });
      res.end('expired');
      return;
    }
    if (req.url === '/no-content') {
      res.writeHead(204, { 'content-type': 'text/html; charset=utf-8' });
      res.end();
      return;
    }
    if (req.url === '/binary.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  });

  const upstreamUrl = await startHttpServer(upstream);
  const { server: devServer, store } = createServer({ persist: false });
  store.overrides = [];
  store.cookies = [];
  store.settings.interceptEnabled = false;
  store.settings.uaProfile = 'desktop-chrome';
  const baseUrl = await startHttpServer(devServer);

  t.after(async () => {
    store.overrides = [];
    store.cookies = [];
    store.settings.interceptEnabled = false;
    await closeHttpServer(devServer);
    await closeHttpServer(upstream);
  });

  await t.test('serves frontend UI and injected devtools hook', async () => {
    const r1 = await fetch(`${baseUrl}/`);
    assert.equal(r1.status, 200);
    const html = await r1.text();
    assert.match(html, /DevBrowser/);

    const r2 = await fetch(`${baseUrl}/__devtools_hook.js`);
    assert.equal(r2.status, 200);
    const js = await r2.text();
    assert.match(js, /__DEVBROWSER_HOOKED__/);
  });

  await t.test('proxies HTML, spoofs Desktop Chrome UA, strips frame-blocking headers, rewrites URLs, and captures response', async () => {
    const target = `${upstreamUrl}/page`;
    const r = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(target)}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-frame-options'), null);
    assert.equal(r.headers.get('content-security-policy'), null);
    assert.match(lastUpstreamHeaders['user-agent'], /Windows NT 10\.0; Win64; x64/);

    const body = await r.text();
    assert.match(body, /__devtools_hook\.js/);
    assert.match(body, /href="\/proxy\?url=http%3A%2F%2F127\.0\.0\.1/);
    assert.match(body, /src="\/proxy\?url=http%3A%2F%2F127\.0\.0\.1/);

    // Verify response was captured in /api/network
    const netRes = await fetch(`${baseUrl}/api/network`);
    const netData = await netRes.json();
    assert.ok(netData.entries.length >= 1);
    const entry = netData.entries.find((e) => e.url === target);
    assert.ok(entry);
    assert.equal(entry.status, 200);

    // Verify full entry details include original x-frame-options header and raw HTML
    const detailRes = await fetch(`${baseUrl}/api/network/${entry.id}`);
    const detail = await detailRes.json();
    assert.equal(detail.responseHeaders['x-frame-options'], 'DENY');
    assert.match(detail.responseBody, /<h1>Hello Upstream<\/h1>/);
  });

  await t.test('persists Set-Cookie in server jar, forwards cookies, and supports cookie import', async () => {
    const r = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/check-cookie`)}`);
    const data = await r.json();
    assert.match(data.cookie, /session_id=abc123/);

    const imp = await fetch(`${baseUrl}/api/cookies/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: '127.0.0.1', raw: 'google_pref=dark; dev=1' }),
    });
    assert.equal(imp.status, 200);
    const impJson = await imp.json();
    assert.equal(impJson.imported, 2);

    const r2 = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/check-cookie`)}`);
    const data2 = await r2.json();
    assert.match(data2.cookie, /google_pref=dark/);
  });

  await t.test('returns raw source code via /api/source', async () => {
    const target = `${upstreamUrl}/page`;
    const r = await fetch(`${baseUrl}/api/source?url=${encodeURIComponent(target)}`);
    assert.equal(r.status, 200);
    const data = await r.json();
    assert.match(data.source, /<title>Mock Desktop Site<\/title>/);
  });

  await t.test('edits response via Override Rule and serves modified body/status', async () => {
    const apiTarget = `${upstreamUrl}/api/data`;
    const ov = await fetch(`${baseUrl}/api/overrides`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pattern: apiTarget,
        matchType: 'exact',
        method: 'GET',
        status: 201,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, msg: 'edited-by-user' }),
        enabled: true,
      }),
    });
    assert.equal(ov.status, 200);

    const r = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(apiTarget)}`);
    assert.equal(r.status, 201);
    const json = await r.json();
    assert.equal(json.msg, 'edited-by-user');
  });

  await t.test('pauses response at Live Breakpoint and releases edited response', async () => {
    // Enable intercept mode
    await fetch(`${baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ interceptEnabled: true, interceptFilter: 'api/data' }),
    });
    // Disable existing overrides so upstream is hit and intercepted
    store.overrides = [];

    const apiTarget = `${upstreamUrl}/api/data`;
    const sseController = new AbortController();
    const sseRes = await fetch(`${baseUrl}/api/events`, { signal: sseController.signal });
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    // Trigger proxied request concurrently
    const proxiedPromise = fetch(`${baseUrl}/proxy?url=${encodeURIComponent(apiTarget)}`);

    let buffer = '';
    let breakpointPayload = null;
    while (!breakpointPayload) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        if (chunk.includes('event: breakpoint:paused')) {
          const dataLine = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (dataLine) {
            breakpointPayload = JSON.parse(dataLine.slice(6));
          }
        }
      }
    }

    assert.ok(breakpointPayload && breakpointPayload.id);
    assert.match(breakpointPayload.body, /original-json/);

    // Resolve breakpoint with edited body & status
    const resolveRes = await fetch(`${baseUrl}/api/breakpoints/${breakpointPayload.id}/resolve`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'edited',
        status: 202,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ok: true, msg: 'live-breakpoint-edit' }),
      }),
    });
    assert.equal(resolveRes.status, 200);

    const proxiedRes = await proxiedPromise;
    assert.equal(proxiedRes.status, 202);
    const finalJson = await proxiedRes.json();
    assert.equal(finalJson.msg, 'live-breakpoint-edit');

    sseController.abort();
  });

  await t.test('rewrites HTML with <base href> and preserves inline <script> literals', () => {
    const html = `<!DOCTYPE html><html><head><base href="https://cdn.example.com/sub/"><script src="app.js"></script><script>var s = "<a href='/keep-inline'>";</script></head><body><a href="docs">Docs</a></body></html>`;
    const rewritten = rewriteHtml(html, 'https://example.com/index.html', 'req-1');
    assert.doesNotMatch(rewritten, /<base\b/i);
    assert.match(rewritten, /src="\/proxy\?url=https%3A%2F%2Fcdn\.example\.com%2Fsub%2Fapp\.js"/);
    assert.match(rewritten, /href="\/proxy\?url=https%3A%2F%2Fcdn\.example\.com%2Fsub%2Fdocs"/);
    assert.match(rewritten, /var s = "<a href='\/keep-inline'>";/);
  });

  await t.test('handles 204 and HEAD responses without injecting hook body', async () => {
    const r204 = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/no-content`)}`);
    assert.equal(r204.status, 204);
    assert.equal(await r204.text(), '');

    const rHead = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/page`)}`, {
      method: 'HEAD',
    });
    assert.equal(rHead.status, 200);
    assert.equal(await rHead.text(), '');
  });

  await t.test('respects cookie path boundaries, Expires deletion, URL-shaped import, and binary replay', async () => {
    await fetch(`${baseUrl}/api/cookies`, { method: 'DELETE' });
    await fetch(`${baseUrl}/api/cookies`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: '127.0.0.1', path: '/app', name: 'scoped', value: 'yes' }),
    });

    const appRes = await (await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/app/test`)}`)).json();
    assert.match(appRes.cookie, /scoped=yes/);

    const appleRes = await (await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/apple`)}`)).json();
    assert.equal(appleRes.cookie, '');

    // Import with full URL as domain should extract hostname
    const imp = await fetch(`${baseUrl}/api/cookies/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domain: 'https://127.0.0.1/login', raw: 'session_id=temp123' }),
    });
    assert.equal(imp.status, 200);

    // Expiring cookie via Expires in the past should remove it
    await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/expire-cookie`)}`);
    const afterExpire = await (await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/check-cookie`)}`)).json();
    assert.doesNotMatch(afterExpire.cookie, /session_id=/);

    // Binary replay marks isBinary: true
    const binProxy = await fetch(`${baseUrl}/proxy?url=${encodeURIComponent(`${upstreamUrl}/binary.png`)}`);
    assert.equal(binProxy.status, 200);
    const reqId = binProxy.headers.get('x-devbrowser-req-id');
    const replayRes = await fetch(`${baseUrl}/api/network/${encodeURIComponent(reqId)}/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(replayRes.status, 200);
    const replayJson = await replayRes.json();
    assert.equal(replayJson.entry.isBinary, true);
  });

  await t.test('dynamically locates devbrowser directory across arbitrary search roots without hardcoded paths', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'devbrowser-locate-'));
    try {
      const fakeProject = path.join(tmpRoot, 'nested', 'workspace', 'devbrowser');
      fs.mkdirSync(path.join(fakeProject, 'server'), { recursive: true });
      fs.writeFileSync(path.join(fakeProject, 'package.json'), JSON.stringify({ name: 'devbrowser' }));
      fs.writeFileSync(path.join(fakeProject, 'server', 'index.js'), '');

      assert.equal(isDevbrowserDir(fakeProject, true), true);
      const found = findDevbrowserDir({ searchRoots: [tmpRoot] });
      assert.equal(found, fs.realpathSync(fakeProject));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
