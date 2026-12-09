'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Store, USER_AGENTS } = require('./store');
const { handleProxyRequest, isTextContentType } = require('./proxy');

const DEFAULT_ROOT_DIR = process.env.DEVBROWSER_DIR
  ? path.resolve(process.env.DEVBROWSER_DIR)
  : path.resolve(__dirname, '..');
const DEFAULT_PUBLIC_DIR = process.env.DEVBROWSER_PUBLIC_DIR
  ? path.resolve(process.env.DEVBROWSER_PUBLIC_DIR)
  : path.join(DEFAULT_ROOT_DIR, 'public');
const DEFAULT_HOOK_PATH = process.env.DEVBROWSER_HOOK_PATH
  ? path.resolve(process.env.DEVBROWSER_HOOK_PATH)
  : path.join(DEFAULT_ROOT_DIR, 'server', 'devtools-hook.js');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) {
        reject(new Error('JSON body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function serveStaticFile(res, filePath) {
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME_TYPES[ext] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(content);
  });
}

function createServer(options = {}) {
  const store = new Store(options);
  const publicDir = options.publicDir ? path.resolve(options.publicDir) : DEFAULT_PUBLIC_DIR;
  const hookPath = options.hookPath ? path.resolve(options.hookPath) : DEFAULT_HOOK_PATH;

  const server = http.createServer(async (req, res) => {
    try {
      let reqUrl;
      try {
        reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      } catch {
        return sendJson(res, 400, { error: 'Invalid request URL' });
      }
      const pathname = reqUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();
      // 1. Proxy endpoint
      if (pathname === '/proxy') {
        const target = reqUrl.searchParams.get('url') || req.headers['x-devbrowser-url'];
        if (!target) {
          return sendJson(res, 400, { error: 'Missing ?url= query parameter' });
        }
        return await handleProxyRequest(req, res, store, target, req.headers.host);
      }

      // 2. Injected DevTools Hook script
      if (pathname === '/__devtools_hook.js') {
        return serveStaticFile(res, hookPath);
      }

      // 3. Server-Sent Events (SSE) stream
      if (pathname === '/api/events' && method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`);
        store.addSseClient(res);

        const heartbeat = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(heartbeat);
            store.removeSseClient(res);
          }
        }, 20000);

        req.on('close', () => {
          clearInterval(heartbeat);
          store.removeSseClient(res);
        });
        return;
      }

      // 4. Network logs API
      if (pathname === '/api/network' && method === 'GET') {
        return sendJson(res, 200, {
          entries: store.logs.map((l) => store.summarizeLog(l)),
        });
      }

      if (pathname === '/api/network' && method === 'DELETE') {
        store.clearLogs();
        return sendJson(res, 200, { ok: true });
      }

      const networkReplayMatch = pathname.match(/^\/api\/network\/([^/]+)\/replay$/);
      if (networkReplayMatch && method === 'POST') {
        const entry = store.getLog(networkReplayMatch[1]);
        if (!entry) return sendJson(res, 404, { error: 'Entry not found' });
        const body = await readJsonBody(req);
        const replayUrl = body.url || entry.url;
        const replayMethod = (body.method || entry.method || 'GET').toUpperCase();
        const ua = store.getActiveUserAgent();
        const rawHeaders = body.headers || entry.requestHeaders || {};
        const headers = {};
        for (const [k, v] of Object.entries(rawHeaders)) {
          const kl = k.toLowerCase();
          if (kl === 'content-length' || kl === 'host' || kl === 'user-agent') continue;
          headers[kl] = v;
        }
        headers['user-agent'] = ua.ua;
        if (!headers.cookie) {
          const jarCookie = store.getCookieHeaderForUrl(replayUrl);
          if (jarCookie) headers.cookie = jarCookie;
        }

        const start = Date.now();
        const upstream = await fetch(replayUrl, {
          method: replayMethod,
          headers,
          body: replayMethod !== 'GET' && replayMethod !== 'HEAD' ? (body.body ?? entry.requestBody ?? undefined) : undefined,
          signal: AbortSignal.timeout(20000),
        });
        const buf = Buffer.from(await upstream.arrayBuffer());
        const ct = upstream.headers.get('content-type') || 'text/plain';
        const isText = isTextContentType(ct);
        const respText = isText ? buf.toString('utf8') : `[Binary ${ct}, ${buf.length} bytes]`;
        const respHeaders = {};
        for (const [k, v] of upstream.headers.entries()) respHeaders[k] = v;

        const newEntry = store.addLog({
          id: require('node:crypto').randomUUID(),
          timestamp: Date.now(),
          method: replayMethod,
          url: replayUrl,
          status: upstream.status,
          statusText: upstream.statusText || 'Replayed',
          type: 'xhr',
          contentType: ct,
          size: buf.length,
          durationMs: Date.now() - start,
          modifiedBy: 'replay',
          isBinary: !isText,
          requestHeaders: headers,
          requestBody: body.body ?? entry.requestBody ?? '',
          responseHeaders: respHeaders,
          responseBody: respText,
        });
        return sendJson(res, 200, { entry: newEntry });
      }

      const networkIdMatch = pathname.match(/^\/api\/network\/([^/]+)$/);
      if (networkIdMatch && method === 'GET') {
        const entry = store.getLog(networkIdMatch[1]);
        if (!entry) return sendJson(res, 404, { error: 'Entry not found' });
        return sendJson(res, 200, entry);
      }

      // 5. Override Rules API
      if (pathname === '/api/overrides' && method === 'GET') {
        return sendJson(res, 200, { overrides: store.overrides });
      }

      if (pathname === '/api/overrides' && method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.pattern) {
          return sendJson(res, 400, { error: 'Override pattern is required' });
        }
        const rule = store.upsertOverride(body);
        return sendJson(res, 200, { rule });
      }

      const overrideIdMatch = pathname.match(/^\/api\/overrides\/([^/]+)$/);
      if (overrideIdMatch && method === 'DELETE') {
        store.deleteOverride(overrideIdMatch[1]);
        return sendJson(res, 200, { ok: true });
      }

      // 6. Breakpoint Resolution API
      const bpMatch = pathname.match(/^\/api\/breakpoints\/([^/]+)\/resolve$/);
      if (bpMatch && method === 'POST') {
        const body = await readJsonBody(req);
        const ok = store.resolveBreakpoint(bpMatch[1], body);
        if (!ok) return sendJson(res, 404, { error: 'Pending breakpoint not found or already resolved' });
        return sendJson(res, 200, { ok: true });
      }

      // 7. Settings & User-Agent Profiles API
      if (pathname === '/api/settings' && method === 'GET') {
        return sendJson(res, 200, {
          settings: store.settings,
          profiles: Object.entries(USER_AGENTS).map(([id, info]) => ({ id, label: info.label, ua: info.ua })),
        });
      }

      if (pathname === '/api/settings' && method === 'POST') {
        const body = await readJsonBody(req);
        if (body.uaProfile !== undefined) store.settings.uaProfile = String(body.uaProfile);
        if (body.customUa !== undefined) store.settings.customUa = String(body.customUa);
        if (body.interceptEnabled !== undefined) store.settings.interceptEnabled = Boolean(body.interceptEnabled);
        if (body.interceptFilter !== undefined) store.settings.interceptFilter = String(body.interceptFilter);
        if (Array.isArray(body.interceptTypes)) store.settings.interceptTypes = body.interceptTypes;
        store.savePersistedState();
        store.emit('settings:updated', store.settings);
        return sendJson(res, 200, { settings: store.settings });
      }

      // 8. Server Cookie Jar API
      if (pathname === '/api/cookies' && method === 'GET') {
        return sendJson(res, 200, { cookies: store.cookies });
      }

      if (pathname === '/api/cookies' && method === 'POST') {
        const body = await readJsonBody(req);
        const cookie = store.upsertCookie(body);
        if (!cookie) return sendJson(res, 400, { error: 'Domain and cookie name are required' });
        return sendJson(res, 200, { cookie });
      }

      if (pathname === '/api/cookies/import' && method === 'POST') {
        const body = await readJsonBody(req);
        let domain = String(body.domain || '').trim().toLowerCase();
        if (/^https?:\/\//i.test(domain)) {
          try {
            domain = new URL(domain).hostname.toLowerCase();
          } catch {
            // Keep original value
          }
        }
        const raw = String(body.raw || '').trim();
        if (!domain || !raw) {
          return sendJson(res, 400, { error: 'Domain and raw cookie string are required' });
        }
        let imported = 0;
        const pairs = raw.split(';');
        for (const pair of pairs) {
          const idx = pair.indexOf('=');
          if (idx <= 0) continue;
          const name = pair.slice(0, idx).trim();
          const value = pair.slice(idx + 1).trim();
          if (name) {
            store.upsertCookie({ domain, path: '/', name, value });
            imported++;
          }
        }
        return sendJson(res, 200, { imported, cookies: store.cookies });
      }

      if (pathname === '/api/cookies' && method === 'DELETE') {
        store.clearCookies();
        return sendJson(res, 200, { ok: true });
      }

      const cookieIdMatch = pathname.match(/^\/api\/cookies\/([^/]+)$/);
      if (cookieIdMatch && method === 'DELETE') {
        store.deleteCookie(cookieIdMatch[1]);
        return sendJson(res, 200, { ok: true });
      }

      // 9. Source code lookup API (returns latest captured source for URL, or fetches fresh)
      if (pathname === '/api/source' && method === 'GET') {
        const target = reqUrl.searchParams.get('url');
        if (!target) return sendJson(res, 400, { error: 'Missing ?url=' });

        const cached = store.logs.find((l) => l.url === target && !l.isBinary);
        if (cached && reqUrl.searchParams.get('fresh') !== '1') {
          return sendJson(res, 200, {
            url: cached.url,
            status: cached.status,
            contentType: cached.contentType,
            source: cached.responseBody,
            fromCache: true,
            logId: cached.id,
          });
        }

        const ua = store.getActiveUserAgent();
        const jarCookie = store.getCookieHeaderForUrl(target);
        const headers = { 'user-agent': ua.ua };
        if (jarCookie) headers.cookie = jarCookie;
        const upstream = await fetch(target, { headers, signal: AbortSignal.timeout(20000) });
        const ct = upstream.headers.get('content-type') || 'text/plain';
        const isText = isTextContentType(ct);
        const buf = Buffer.from(await upstream.arrayBuffer());
        const source = isText ? buf.toString('utf8') : `[Binary ${ct}, ${buf.length} bytes]`;
        return sendJson(res, 200, {
          url: target,
          status: upstream.status,
          contentType: ct,
          source,
          isBinary: !isText,
          fromCache: false,
        });
      }

      // 10. Static Frontend UI
      if (pathname === '/' || pathname === '/index.html') {
        return serveStaticFile(res, path.join(publicDir, 'index.html'));
      }
      if (pathname === '/styles.css') {
        return serveStaticFile(res, path.join(publicDir, 'styles.css'));
      }
      if (pathname === '/app.js') {
        return serveStaticFile(res, path.join(publicDir, 'app.js'));
      }

      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not Found');
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || 'Internal Server Error' });
      } else {
        res.end();
      }
    }
  });

  return { server, store };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 8080;
  const HOST = process.env.HOST || '0.0.0.0';
  const { server } = createServer();
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Error: Port ${PORT} is already in use. Try PORT=${PORT + 1} devbrowser`);
    } else {
      console.error(`Server error: ${err.message}`);
    }
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`DevBrowser Full-Stack Server running at http://localhost:${PORT}`);
    console.log(`LAN / Phone access: http://${HOST}:${PORT}`);
  });
}

module.exports = { createServer };
