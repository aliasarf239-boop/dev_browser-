'use strict';

const crypto = require('node:crypto');

const TEXT_MIME_PATTERNS = [
  /^text\//i,
  /application\/json/i,
  /application\/javascript/i,
  /application\/x-javascript/i,
  /application\/xml/i,
  /application\/xhtml\+xml/i,
  /application\/x-www-form-urlencoded/i,
  /image\/svg\+xml/i,
  /\+json$/i,
  /\+xml$/i,
];

const STRIPPED_RESPONSE_HEADERS = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'set-cookie',
]);

function isTextContentType(contentType = '') {
  const mime = contentType.split(';')[0].trim();
  if (!mime) return true;
  return TEXT_MIME_PATTERNS.some((re) => re.test(mime));
}

function classifyResourceType(contentType = '', accept = '', dest = '') {
  const ct = contentType.toLowerCase();
  const d = dest.toLowerCase();
  if (d === 'document' || ct.includes('text/html') || ct.includes('application/xhtml+xml')) return 'document';
  if (d === 'script' || ct.includes('javascript')) return 'script';
  if (d === 'style' || ct.includes('text/css')) return 'stylesheet';
  if (d === 'image' || ct.startsWith('image/')) return 'image';
  if (ct.includes('json') || ct.includes('xml') || accept.includes('application/json') || d === 'empty') return 'xhr';
  return 'other';
}

function escapeHtmlAttr(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function resolveProxyUrl(rawRef, baseUrl) {
  if (!rawRef) return null;
  const trimmed = rawRef.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('mailto:') ||
    trimmed.startsWith('tel:') ||
    trimmed.startsWith('/proxy?url=') ||
    trimmed.startsWith('/__devtools_hook.js')
  ) {
    return null;
  }
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') {
      return null;
    }
    return `/proxy?url=${encodeURIComponent(resolved.toString())}`;
  } catch {
    return null;
  }
}

function rewriteCssUrls(cssText, baseUrl) {
  let out = cssText.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (full, quote, ref) => {
    const proxied = resolveProxyUrl(ref, baseUrl);
    if (!proxied) return full;
    return `url("${proxied}")`;
  });
  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (full, quote, ref) => {
    const proxied = resolveProxyUrl(ref, baseUrl);
    if (!proxied) return full;
    return `@import "${proxied}"`;
  });
  return out;
}

function rewriteSrcset(srcsetVal, baseUrl) {
  return srcsetVal
    .split(',')
    .map((part) => {
      const trimmed = part.trim();
      if (!trimmed) return trimmed;
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx === -1) {
        return resolveProxyUrl(trimmed, baseUrl) || trimmed;
      }
      const urlPart = trimmed.slice(0, spaceIdx);
      const descPart = trimmed.slice(spaceIdx);
      return (resolveProxyUrl(urlPart, baseUrl) || urlPart) + descPart;
    })
    .join(', ');
}

function rewriteTagAttributes(htmlFragment, baseUrl) {
  let out = htmlFragment.replace(
    /\b(href|src|action|poster|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
    (full, attr, dq, sq, uq) => {
      const val = dq !== undefined ? dq : sq !== undefined ? sq : uq;
      const proxied = resolveProxyUrl(val, baseUrl);
      if (!proxied) return full;
      return `${attr}="${escapeHtmlAttr(proxied)}"`;
    }
  );
  out = out.replace(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (full, dq, sq) => {
    const val = dq !== undefined ? dq : sq;
    return `srcset="${escapeHtmlAttr(rewriteSrcset(val, baseUrl))}"`;
  });
  return out;
}

function rewriteHtml(html, targetUrl, reqId) {
  let out = html;
  let effectiveBaseUrl = targetUrl;

  // Extract <base href="..."> so relative URLs resolve against it, then remove <base>
  // so it doesn't break browser resolution after /proxy rewriting.
  out = out.replace(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))[^>]*>/gi, (full, dq, sq, uq) => {
    const rawBase = (dq !== undefined ? dq : sq !== undefined ? sq : uq || '').trim();
    if (rawBase) {
      try {
        effectiveBaseUrl = new URL(rawBase, targetUrl).toString();
      } catch {
        // Keep targetUrl if base href is invalid.
      }
    }
    return '';
  });

  // Remove meta CSP and X-Frame-Options tags so injected devtools and user edits work.
  out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?(?:Content-Security-Policy|X-Frame-Options)["']?[^>]*>/gi, '');

  // Strip SRI integrity & nonce attributes so edited scripts/styles and injected hook execute.
  out = out.replace(/\s+(?:integrity|nonce)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');

  // Protect inline <script> bodies from attribute regex rewriting while still rewriting <script src=...>.
  const savedScripts = [];
  out = out.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (full, openTag, scriptBody, closeTag) => {
    const token = `__DEVBROWSER_SCRIPT_${savedScripts.length}__`;
    savedScripts.push(rewriteTagAttributes(openTag, effectiveBaseUrl) + scriptBody + closeTag);
    return token;
  });

  // Rewrite common URL-bearing attributes and srcset on remaining HTML.
  out = rewriteTagAttributes(out, effectiveBaseUrl);

  // Restore <script> blocks.
  for (let i = 0; i < savedScripts.length; i++) {
    out = out.replace(`__DEVBROWSER_SCRIPT_${i}__`, () => savedScripts[i]);
  }

  // Rewrite inline <style> blocks.
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (full, open, css, close) => {
    return open + rewriteCssUrls(css, effectiveBaseUrl) + close;
  });

  const hookTag = `<script src="/__devtools_hook.js" data-target-url="${escapeHtmlAttr(targetUrl)}" data-req-id="${escapeHtmlAttr(reqId)}"></script>`;

  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/<head\b[^>]*>/i, (match) => `${match}\n${hookTag}`);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/<html\b[^>]*>/i, (match) => `${match}\n<head>${hookTag}</head>`);
  } else {
    out = `${hookTag}\n${out}`;
  }

  return out;
}

function readRequestBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function headersObjectFromFetch(fetchHeaders) {
  const obj = {};
  for (const [k, v] of fetchHeaders.entries()) {
    obj[k.toLowerCase()] = v;
  }
  return obj;
}

async function handleProxyRequest(req, res, store, rawTargetUrl, serverHost) {
  const startTime = Date.now();
  const id = crypto.randomUUID();
  const method = (req.method || 'GET').toUpperCase();

  let parsedTarget;
  try {
    parsedTarget = new URL(rawTargetUrl);
  } catch {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid target URL', url: rawTargetUrl }));
    return;
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Only http:// and https:// URLs are supported' }));
    return;
  }

  if (serverHost && parsedTarget.host === serverHost && parsedTarget.pathname.startsWith('/proxy')) {
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Proxy loop detected' }));
    return;
  }

  const targetUrl = parsedTarget.toString();
  const reqBodyBuf = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readRequestBody(req);
  const reqBodyText = reqBodyBuf.length > 0 ? reqBodyBuf.toString('utf8') : '';

  const uaProfile = store.getActiveUserAgent();
  const outgoingHeaders = {
    'user-agent': uaProfile.ua,
    accept: req.headers['accept'] || 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'accept-language': req.headers['accept-language'] || 'en-US,en;q=0.9',
    referer: parsedTarget.origin + '/',
  };
  if (uaProfile.secChUa) outgoingHeaders['sec-ch-ua'] = uaProfile.secChUa;
  if (uaProfile.secChUaPlatform) outgoingHeaders['sec-ch-ua-platform'] = uaProfile.secChUaPlatform;
  if (uaProfile.secChUaMobile) outgoingHeaders['sec-ch-ua-mobile'] = uaProfile.secChUaMobile;
  if (req.headers['content-type']) outgoingHeaders['content-type'] = req.headers['content-type'];

  const jarCookie = store.getCookieHeaderForUrl(targetUrl);
  if (jarCookie) {
    outgoingHeaders['cookie'] = jarCookie;
  }

  const destHint = req.headers['x-devbrowser-dest'] || req.headers['sec-fetch-dest'] || '';

  // 1. Check URL Override Rules before hitting upstream.
  const matchedRule = store.findMatchingOverride(targetUrl, method);
  if (matchedRule) {
    const status = Number(matchedRule.status) || 200;
    const rawHeaders = { ...matchedRule.headers };
    const contentType = rawHeaders['content-type'] || rawHeaders['Content-Type'] || 'text/html; charset=utf-8';
    const bodyText = matchedRule.body || '';
    const resourceType = classifyResourceType(contentType, outgoingHeaders.accept, destHint);

    store.addLog({
      id,
      timestamp: Date.now(),
      method,
      url: targetUrl,
      status,
      statusText: 'Override Rule',
      type: resourceType,
      contentType,
      size: Buffer.byteLength(bodyText, 'utf8'),
      durationMs: Date.now() - startTime,
      modifiedBy: 'override',
      overrideRuleId: matchedRule.id,
      isBinary: false,
      requestHeaders: outgoingHeaders,
      requestBody: reqBodyText,
      responseHeaders: rawHeaders,
      responseBody: bodyText,
    });

    sendProcessedResponse(res, {
      id,
      method,
      targetUrl,
      status,
      headers: rawHeaders,
      bodyBuffer: Buffer.from(bodyText, 'utf8'),
      contentType,
      isBinary: false,
      store,
      resourceType,
    });
    return;
  }

  // 2. Fetch upstream response.
  let upstreamRes;
  try {
    upstreamRes = await fetch(targetUrl, {
      method,
      headers: outgoingHeaders,
      body: reqBodyBuf.length > 0 ? reqBodyBuf : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(25000),
    });
  } catch (err) {
    const errBody = JSON.stringify({ error: 'Upstream request failed', message: err.message, url: targetUrl }, null, 2);
    store.addLog({
      id,
      timestamp: Date.now(),
      method,
      url: targetUrl,
      status: 502,
      statusText: 'Bad Gateway',
      type: 'other',
      contentType: 'application/json',
      size: Buffer.byteLength(errBody),
      durationMs: Date.now() - startTime,
      modifiedBy: null,
      isBinary: false,
      requestHeaders: outgoingHeaders,
      requestBody: reqBodyText,
      responseHeaders: { 'content-type': 'application/json' },
      responseBody: errBody,
    });
    res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
    res.end(buildErrorPage(targetUrl, err.message));
    return;
  }

  // Persist cookies from Set-Cookie headers.
  const setCookies = typeof upstreamRes.headers.getSetCookie === 'function'
    ? upstreamRes.headers.getSetCookie()
    : [];
  if (setCookies.length > 0) {
    store.setCookiesFromHeader(targetUrl, setCookies);
  }

  let status = upstreamRes.status;
  let statusText = upstreamRes.statusText || '';
  let rawHeaders = headersObjectFromFetch(upstreamRes.headers);
  if (setCookies.length > 0) {
    rawHeaders['set-cookie'] = setCookies.join('\n');
  }

  // Handle 3xx redirects through /proxy so navigation stays captured.
  if (status >= 300 && status < 400 && rawHeaders.location) {
    if (upstreamRes.body && typeof upstreamRes.body.cancel === 'function') {
      upstreamRes.body.cancel().catch(() => {});
    }
    let resolvedLoc = rawHeaders.location;
    try {
      resolvedLoc = new URL(rawHeaders.location, targetUrl).toString();
    } catch {
      // Keep original if unparseable
    }
    store.addLog({
      id,
      timestamp: Date.now(),
      method,
      url: targetUrl,
      status,
      statusText: statusText || 'Redirect',
      type: 'document',
      contentType: rawHeaders['content-type'] || 'text/plain',
      size: 0,
      durationMs: Date.now() - startTime,
      modifiedBy: null,
      isBinary: false,
      requestHeaders: outgoingHeaders,
      requestBody: reqBodyText,
      responseHeaders: rawHeaders,
      responseBody: `Redirect -> ${resolvedLoc}`,
    });

    const outHeaders = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (!STRIPPED_RESPONSE_HEADERS.has(k.toLowerCase())) {
        outHeaders[k] = v;
      }
    }
    outHeaders['location'] = `/proxy?url=${encodeURIComponent(resolvedLoc)}`;
    outHeaders['x-devbrowser-target-url'] = targetUrl;
    res.writeHead(status, outHeaders);
    res.end();
    return;
  }

  const arrayBuf = await upstreamRes.arrayBuffer();
  let bodyBuffer = Buffer.from(arrayBuf);
  let contentType = rawHeaders['content-type'] || 'application/octet-stream';
  const isText = isTextContentType(contentType);
  const resourceType = classifyResourceType(contentType, outgoingHeaders.accept, destHint);
  let bodyText = isText ? bodyBuffer.toString('utf8') : `[Binary ${contentType}, ${bodyBuffer.length} bytes]`;
  let modifiedBy = null;

  // 3. Live Breakpoint Interception if enabled.
  if (isText && store.shouldIntercept(targetUrl, resourceType)) {
    const decision = await store.pauseForBreakpoint({
      id,
      method,
      url: targetUrl,
      type: resourceType,
      status,
      headers: rawHeaders,
      body: bodyText,
    });

    if (decision && decision.action === 'drop') {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Request dropped at DevBrowser breakpoint');
      return;
    }

    if (decision && decision.action === 'edited') {
      status = Number(decision.status) || status;
      if (decision.headers && typeof decision.headers === 'object') {
        rawHeaders = decision.headers;
        contentType = rawHeaders['content-type'] || contentType;
      }
      bodyText = typeof decision.body === 'string' ? decision.body : bodyText;
      bodyBuffer = Buffer.from(bodyText, 'utf8');
      modifiedBy = 'breakpoint';
      statusText = 'Modified at Breakpoint';
    }
  }

  // Record entry in Network capture store.
  const logEntry = store.addLog({
    id,
    timestamp: Date.now(),
    method,
    url: targetUrl,
    status,
    statusText,
    type: resourceType,
    contentType,
    size: bodyBuffer.length,
    durationMs: Date.now() - startTime,
    modifiedBy,
    isBinary: !isText,
    requestHeaders: outgoingHeaders,
    requestBody: reqBodyText,
    responseHeaders: rawHeaders,
    responseBody: bodyText,
  });

  if (resourceType === 'document' && req.headers['sec-fetch-dest'] === 'iframe') {
    store.currentPageUrl = targetUrl;
  }

  sendProcessedResponse(res, {
    id: logEntry.id,
    method,
    targetUrl,
    status,
    headers: rawHeaders,
    bodyBuffer,
    contentType,
    isBinary: !isText,
    store,
    resourceType,
  });
}

function sendProcessedResponse(res, opts) {
  const { id, method, targetUrl, status, headers, bodyBuffer, contentType, isBinary, resourceType } = opts;

  const noBodyResponse = method === 'HEAD' || status === 204 || status === 205 || status === 304;
  let finalBuffer = noBodyResponse ? Buffer.alloc(0) : bodyBuffer;
  const ctLower = (contentType || '').toLowerCase();

  if (!noBodyResponse && !isBinary) {
    if (ctLower.includes('text/html') || ctLower.includes('application/xhtml+xml')) {
      const rewritten = rewriteHtml(bodyBuffer.toString('utf8'), targetUrl, id);
      finalBuffer = Buffer.from(rewritten, 'utf8');
    } else if (ctLower.includes('text/css')) {
      const rewritten = rewriteCssUrls(bodyBuffer.toString('utf8'), targetUrl);
      finalBuffer = Buffer.from(rewritten, 'utf8');
    }
  }

  const outHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const kl = k.toLowerCase();
    if (!STRIPPED_RESPONSE_HEADERS.has(kl)) {
      outHeaders[kl] = v;
    }
  }
  if (!noBodyResponse) {
    outHeaders['content-type'] = contentType || (resourceType === 'document' ? 'text/html; charset=utf-8' : 'application/octet-stream');
  }
  outHeaders['x-devbrowser-target-url'] = targetUrl;
  outHeaders['x-devbrowser-req-id'] = id;
  outHeaders['cache-control'] = 'no-store';

  res.writeHead(status, outHeaders);
  if (noBodyResponse) {
    res.end();
  } else {
    res.end(finalBuffer);
  }
}

function buildErrorPage(targetUrl, message) {
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>DevBrowser Proxy Error</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0d1117; color: #e6edf3; padding: 24px; }
  .card { max-width: 680px; margin: 40px auto; background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 20px; }
  h2 { color: #f85149; margin-top: 0; }
  code { background: #0d1117; padding: 2px 6px; border-radius: 4px; word-break: break-all; }
</style></head>
<body>
  <div class="card">
    <h2>Failed to load page through proxy</h2>
    <p><strong>URL:</strong> <code>${escapeHtmlAttr(targetUrl)}</code></p>
    <p><strong>Error:</strong> <code>${escapeHtmlAttr(message)}</code></p>
    <p>Check the Network tab in DevBrowser for captured details, or try another URL.</p>
  </div>
</body>
</html>`;
}

module.exports = {
  handleProxyRequest,
  rewriteHtml,
  rewriteCssUrls,
  resolveProxyUrl,
  isTextContentType,
};
