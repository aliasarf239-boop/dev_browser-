'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_DATA_DIR = process.env.DEVBROWSER_DATA_DIR
  ? path.resolve(process.env.DEVBROWSER_DATA_DIR)
  : path.join(__dirname, '..', '.data');

const USER_AGENTS = {
  'desktop-chrome': {
    label: 'Desktop Chrome (Win10)',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Windows"',
    secChUaMobile: '?0',
  },
  'desktop-linux': {
    label: 'Desktop Chrome (Linux)',
    ua: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Linux"',
    secChUaMobile: '?0',
  },
  'desktop-firefox': {
    label: 'Desktop Firefox (Win10)',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
    secChUa: '',
    secChUaPlatform: '',
    secChUaMobile: '',
  },
  'mobile-android': {
    label: 'Mobile Chrome (Android)',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    secChUa: '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
    secChUaPlatform: '"Android"',
    secChUaMobile: '?1',
  },
};

class Store {
  constructor(options = {}) {
    this.persist = options.persist !== false;
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : DEFAULT_DATA_DIR;
    this.stateFile = path.join(this.dataDir, 'state.json');
    this.logs = [];
    this.maxLogs = 300;
    this.overrides = [];
    this.cookies = []; // { id, domain, path, name, value, secure, httpOnly, expires }
    this.settings = {
      uaProfile: 'desktop-chrome',
      customUa: '',
      interceptEnabled: false,
      interceptFilter: '',
      interceptTypes: ['document', 'xhr', 'script', 'stylesheet'],
      stripCsp: true,
    };
    this.pendingBreakpoints = new Map(); // id -> { entry, resolve, reject, timer }
    this.sseClients = new Set();
    this.currentPageUrl = '';
    if (this.persist) {
      this.loadPersistedState();
    }
  }

  loadPersistedState() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (Array.isArray(raw.overrides)) this.overrides = raw.overrides;
        if (Array.isArray(raw.cookies)) this.cookies = raw.cookies;
        if (raw.settings && typeof raw.settings === 'object') {
          this.settings = { ...this.settings, ...raw.settings };
        }
      }
    } catch {
      // Ignore corrupt persisted state and start clean.
    }
  }

  savePersistedState() {
    if (!this.persist) return;
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const payload = {
        overrides: this.overrides,
        cookies: this.cookies,
        settings: this.settings,
      };
      fs.writeFileSync(this.stateFile, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // Non-fatal persistence error.
    }
  }

  addSseClient(res) {
    this.sseClients.add(res);
  }

  removeSseClient(res) {
    this.sseClients.delete(res);
  }

  emit(event, data) {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(line);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  getActiveUserAgent() {
    if (this.settings.uaProfile === 'custom' && this.settings.customUa.trim()) {
      return {
        label: 'Custom UA',
        ua: this.settings.customUa.trim(),
        secChUa: '',
        secChUaPlatform: '',
        secChUaMobile: '',
      };
    }
    return USER_AGENTS[this.settings.uaProfile] || USER_AGENTS['desktop-chrome'];
  }

  addLog(entry) {
    this.logs.unshift(entry);
    if (this.logs.length > this.maxLogs) {
      this.logs.length = this.maxLogs;
    }
    this.emit('network:entry', this.summarizeLog(entry));
    return entry;
  }

  summarizeLog(entry) {
    return {
      id: entry.id,
      timestamp: entry.timestamp,
      method: entry.method,
      url: entry.url,
      status: entry.status,
      statusText: entry.statusText,
      type: entry.type,
      contentType: entry.contentType,
      size: entry.size,
      durationMs: entry.durationMs,
      modifiedBy: entry.modifiedBy,
      isBinary: entry.isBinary,
    };
  }

  getLog(id) {
    return this.logs.find((l) => l.id === id) || null;
  }

  clearLogs() {
    this.logs = [];
    this.emit('network:cleared', {});
  }

  findMatchingOverride(url, method = 'GET') {
    for (const rule of this.overrides) {
      if (!rule.enabled) continue;
      if (rule.method && rule.method !== 'ALL' && rule.method.toUpperCase() !== method.toUpperCase()) {
        continue;
      }
      if (matchPattern(rule.pattern, rule.matchType || 'contains', url)) {
        return rule;
      }
    }
    return null;
  }

  upsertOverride(data) {
    const id = data.id || crypto.randomUUID();
    const existingIdx = this.overrides.findIndex((o) => o.id === id);
    const rule = {
      id,
      name: data.name || data.pattern || 'Override Rule',
      enabled: data.enabled !== undefined ? Boolean(data.enabled) : true,
      matchType: data.matchType || 'exact', // exact | contains | regex
      pattern: String(data.pattern || ''),
      method: (data.method || 'ALL').toUpperCase(),
      status: Number(data.status) || 200,
      headers: data.headers && typeof data.headers === 'object' ? data.headers : { 'content-type': 'text/html; charset=utf-8' },
      body: typeof data.body === 'string' ? data.body : '',
      updatedAt: Date.now(),
    };
    if (existingIdx >= 0) {
      this.overrides[existingIdx] = rule;
    } else {
      this.overrides.unshift(rule);
    }
    this.savePersistedState();
    this.emit('overrides:updated', this.overrides);
    return rule;
  }

  deleteOverride(id) {
    this.overrides = this.overrides.filter((o) => o.id !== id);
    this.savePersistedState();
    this.emit('overrides:updated', this.overrides);
  }

  shouldIntercept(url, type) {
    if (!this.settings.interceptEnabled) return false;
    const types = this.settings.interceptTypes || [];
    if (types.length > 0 && !types.includes(type)) return false;
    const filter = (this.settings.interceptFilter || '').trim();
    if (!filter || filter === '*') return true;
    return url.toLowerCase().includes(filter.toLowerCase());
  }

  pauseForBreakpoint(payload) {
    const id = payload.id;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingBreakpoints.has(id)) {
          this.pendingBreakpoints.delete(id);
          this.emit('breakpoint:resolved', { id, action: 'timeout' });
          resolve({ action: 'passthrough' });
        }
      }, 120000);

      this.pendingBreakpoints.set(id, {
        payload,
        resolve: (decision) => {
          clearTimeout(timer);
          this.pendingBreakpoints.delete(id);
          this.emit('breakpoint:resolved', { id, action: decision.action || 'edited' });
          resolve(decision);
        },
      });

      this.emit('breakpoint:paused', payload);
    });
  }

  resolveBreakpoint(id, decision) {
    const item = this.pendingBreakpoints.get(id);
    if (!item) return false;
    item.resolve(decision);
    return true;
  }

  // Cookie Jar management
  setCookiesFromHeader(targetUrl, setCookieHeaders) {
    if (!Array.isArray(setCookieHeaders) || setCookieHeaders.length === 0) return;
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      return;
    }
    const hostname = parsedUrl.hostname.toLowerCase();

    for (const raw of setCookieHeaders) {
      const parts = raw.split(';').map((s) => s.trim());
      if (!parts[0] || !parts[0].includes('=')) continue;
      const eqIdx = parts[0].indexOf('=');
      const name = parts[0].slice(0, eqIdx).trim();
      const value = parts[0].slice(eqIdx + 1).trim();
      if (!name) continue;

      let domain = hostname;
      let cookiePath = '/';
      let secure = false;
      let httpOnly = false;
      let maxAge = null;
      let expiresAt = null;

      for (let i = 1; i < parts.length; i++) {
        const attr = parts[i];
        const attrEq = attr.indexOf('=');
        const k = (attrEq >= 0 ? attr.slice(0, attrEq) : attr).trim().toLowerCase();
        const v = attrEq >= 0 ? attr.slice(attrEq + 1).trim() : '';
        if (k === 'domain' && v) {
          const cleanDom = v.replace(/^\./, '').toLowerCase();
          if (hostname === cleanDom || hostname.endsWith('.' + cleanDom)) {
            domain = v.toLowerCase();
          }
        } else if (k === 'path' && v) {
          cookiePath = v;
        } else if (k === 'secure') {
          secure = true;
        } else if (k === 'httponly') {
          httpOnly = true;
        } else if (k === 'max-age') {
          const n = Number(v);
          if (!Number.isNaN(n)) maxAge = n;
        } else if (k === 'expires' && v) {
          const parsed = Date.parse(v);
          if (!Number.isNaN(parsed)) expiresAt = parsed;
        }
      }

      const keyIdx = this.cookies.findIndex(
        (c) => c.name === name && c.domain === domain && c.path === cookiePath
      );

      const isExpired = (maxAge !== null && maxAge <= 0) || (maxAge === null && expiresAt !== null && expiresAt <= Date.now());
      if (isExpired) {
        if (keyIdx >= 0) this.cookies.splice(keyIdx, 1);
        continue;
      }

      const cookieObj = {
        id: keyIdx >= 0 ? this.cookies[keyIdx].id : crypto.randomUUID(),
        domain,
        path: cookiePath,
        name,
        value,
        secure,
        httpOnly,
        updatedAt: Date.now(),
      };
      if (keyIdx >= 0) {
        this.cookies[keyIdx] = cookieObj;
      } else {
        this.cookies.push(cookieObj);
      }
    }
    this.savePersistedState();
    this.emit('cookies:updated', this.cookies);
  }

  getCookieHeaderForUrl(targetUrl) {
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      return '';
    }
    const host = parsedUrl.hostname.toLowerCase();
    const reqPath = parsedUrl.pathname || '/';
    const isHttps = parsedUrl.protocol === 'https:';

    const matched = this.cookies.filter((c) => {
      if (c.secure && !isHttps) return false;
      const dom = c.domain.toLowerCase();
      const domainMatch = dom.startsWith('.')
        ? host === dom.slice(1) || host.endsWith(dom)
        : host === dom || host.endsWith('.' + dom);
      if (!domainMatch) return false;
      const cookiePath = c.path || '/';
      if (cookiePath === '/') return true;
      const prefix = cookiePath.endsWith('/') ? cookiePath : cookiePath + '/';
      return reqPath === cookiePath || reqPath.startsWith(prefix);
    });

    if (matched.length === 0) return '';
    return matched.map((c) => `${c.name}=${c.value}`).join('; ');
  }

  upsertCookie(cookie) {
    const id = cookie.id || crypto.randomUUID();
    const domain = String(cookie.domain || '').trim().toLowerCase();
    const name = String(cookie.name || '').trim();
    if (!domain || !name) return null;
    const obj = {
      id,
      domain,
      path: String(cookie.path || '/').trim() || '/',
      name,
      value: String(cookie.value ?? ''),
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      updatedAt: Date.now(),
    };
    const idx = this.cookies.findIndex((c) => c.id === id || (c.domain === obj.domain && c.name === obj.name && c.path === obj.path));
    if (idx >= 0) {
      this.cookies[idx] = { ...obj, id: this.cookies[idx].id };
    } else {
      this.cookies.push(obj);
    }
    this.savePersistedState();
    this.emit('cookies:updated', this.cookies);
    return obj;
  }

  deleteCookie(id) {
    this.cookies = this.cookies.filter((c) => c.id !== id);
    this.savePersistedState();
    this.emit('cookies:updated', this.cookies);
  }

  clearCookies() {
    this.cookies = [];
    this.savePersistedState();
    this.emit('cookies:updated', this.cookies);
  }
}

function matchPattern(pattern, matchType, url) {
  if (!pattern) return false;
  if (matchType === 'exact') {
    return url === pattern;
  }
  if (matchType === 'regex') {
    try {
      return new RegExp(pattern, 'i').test(url);
    } catch {
      return false;
    }
  }
  return url.toLowerCase().includes(pattern.toLowerCase());
}

module.exports = {
  Store,
  USER_AGENTS,
};
