(function () {
  if (window.__DEVBROWSER_HOOKED__) return;
  window.__DEVBROWSER_HOOKED__ = true;

  var scriptEl = document.currentScript;
  var INITIAL_TARGET_URL = (scriptEl && scriptEl.getAttribute('data-target-url')) || window.location.href;
  var INITIAL_REQ_ID = (scriptEl && scriptEl.getAttribute('data-req-id')) || '';
  var currentTargetUrl = INITIAL_TARGET_URL;

  function postToParent(type, payload) {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ channel: 'devbrowser', type: type, payload: payload }, '*');
      }
    } catch (_) {}
  }

  function resolveAgainstTarget(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    var trimmed = rawUrl.trim();
    if (
      !trimmed ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('javascript:') ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('blob:') ||
      trimmed.startsWith('mailto:') ||
      trimmed.startsWith('tel:')
    ) {
      return null;
    }
    if (trimmed.startsWith('/proxy?url=')) {
      try {
        var u = new URL(trimmed, window.location.origin);
        return u.searchParams.get('url');
      } catch (_) {
        return null;
      }
    }
    if (trimmed.startsWith('/__devtools_hook.js')) return null;
    try {
      // If browser resolved relative path against localhost origin, rebase onto currentTargetUrl
      var originPrefix = window.location.origin + '/';
      if (trimmed.startsWith(originPrefix) && !currentTargetUrl.startsWith(originPrefix)) {
        var rel = trimmed.slice(originPrefix.length);
        return new URL(rel, currentTargetUrl).toString();
      }
      return new URL(trimmed, currentTargetUrl).toString();
    } catch (_) {
      return null;
    }
  }

  function toProxyUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return rawUrl;
    if (rawUrl.startsWith('/proxy?url=') || rawUrl.startsWith(window.location.origin + '/proxy?url=')) {
      return rawUrl;
    }
    var resolved = resolveAgainstTarget(rawUrl);
    if (!resolved) return rawUrl;
    return '/proxy?url=' + encodeURIComponent(resolved);
  }

  // Safe value serializer for Console & REPL
  function serializeValue(val, depth) {
    depth = depth || 0;
    if (val === null) return 'null';
    if (val === undefined) return 'undefined';
    var t = typeof val;
    if (t === 'string') return depth === 0 ? val : JSON.stringify(val);
    if (t === 'number' || t === 'boolean' || t === 'bigint') return String(val);
    if (t === 'symbol') return val.toString();
    if (t === 'function') return '[Function: ' + (val.name || 'anonymous') + ']';
    if (val instanceof Error) return val.stack || val.name + ': ' + val.message;
    if (typeof Element !== 'undefined' && val instanceof Element) {
      var idPart = val.id ? '#' + val.id : '';
      var clsPart = typeof val.className === 'string' && val.className.trim()
        ? '.' + val.className.trim().split(/\s+/).slice(0, 2).join('.')
        : '';
      return '<' + val.tagName.toLowerCase() + idPart + clsPart + '>';
    }
    if (depth >= 2) {
      return Array.isArray(val) ? '[Array(' + val.length + ')]' : '[Object]';
    }
    try {
      if (Array.isArray(val)) {
        var items = val.slice(0, 20).map(function (v) { return serializeValue(v, depth + 1); });
        if (val.length > 20) items.push('... +' + (val.length - 20) + ' more');
        return '[' + items.join(', ') + ']';
      }
      var keys = Object.keys(val);
      var pairs = keys.slice(0, 20).map(function (k) {
        return k + ': ' + serializeValue(val[k], depth + 1);
      });
      if (keys.length > 20) pairs.push('... +' + (keys.length - 20) + ' keys');
      return '{ ' + pairs.join(', ') + ' }';
    } catch (_) {
      return String(val);
    }
  }

  // 1. Hook Console methods
  ['log', 'info', 'warn', 'error', 'debug', 'table'].forEach(function (level) {
    var orig = console[level];
    console[level] = function () {
      var args = Array.prototype.slice.call(arguments);
      postToParent('console:entry', {
        level: level,
        args: args.map(function (a) { return serializeValue(a, 0); }),
        timestamp: Date.now(),
      });
      if (typeof orig === 'function') {
        return orig.apply(console, arguments);
      }
    };
  });

  window.addEventListener('error', function (ev) {
    postToParent('console:entry', {
      level: 'error',
      args: [ev.message + (ev.filename ? ' (' + ev.filename + ':' + ev.lineno + ')' : '')],
      timestamp: Date.now(),
    });
  });

  window.addEventListener('unhandledrejection', function (ev) {
    postToParent('console:entry', {
      level: 'error',
      args: ['Unhandled Promise Rejection: ' + serializeValue(ev.reason, 0)],
      timestamp: Date.now(),
    });
  });

  // 2. Hook fetch & XMLHttpRequest
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      try {
        var newInit = init ? Object.assign({}, init) : {};
        var headers = new Headers(newInit.headers || (input instanceof Request ? input.headers : undefined) || {});
        if (!headers.has('x-devbrowser-dest')) {
          headers.set('x-devbrowser-dest', 'empty');
        }
        newInit.headers = headers;

        if (typeof input === 'string') {
          return origFetch(toProxyUrl(input), newInit);
        } else if (typeof URL !== 'undefined' && input instanceof URL) {
          return origFetch(toProxyUrl(input.toString()), newInit);
        } else if (input instanceof Request) {
          var proxied = toProxyUrl(input.url);
          var reqInit = {
            method: newInit.method || input.method,
            headers: headers,
            credentials: newInit.credentials || input.credentials,
            cache: newInit.cache || input.cache,
            redirect: newInit.redirect || input.redirect,
          };
          if (newInit.body !== undefined) {
            reqInit.body = newInit.body;
          } else if (input.method !== 'GET' && input.method !== 'HEAD' && input.body) {
            reqInit.body = input.clone().body;
            reqInit.duplex = 'half';
          }
          return origFetch(proxied, reqInit);
        }
      } catch (_) {}
      return origFetch(input, init);
    };
  }

  if (typeof XMLHttpRequest !== 'undefined') {
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') {
        args[1] = toProxyUrl(url);
      }
      this.__devbrowserIsXhr = true;
      return origOpen.apply(this, args);
    };
    XMLHttpRequest.prototype.send = function () {
      try {
        if (this.__devbrowserIsXhr) {
          this.setRequestHeader('x-devbrowser-dest', 'empty');
        }
      } catch (_) {}
      return origSend.apply(this, arguments);
    };
  }

  // 3. Intercept History API so SPAs don't break /proxy URL
  if (window.history) {
    var origPushState = window.history.pushState.bind(window.history);
    var origReplaceState = window.history.replaceState.bind(window.history);
    window.history.pushState = function (state, title, url) {
      if (url) {
        var resolved = resolveAgainstTarget(String(url));
        if (resolved) {
          currentTargetUrl = resolved;
          postToParent('page:url-change', { url: currentTargetUrl, title: document.title });
          return origPushState(state, title, '/proxy?url=' + encodeURIComponent(currentTargetUrl));
        }
      }
      return origPushState(state, title, url);
    };
    window.history.replaceState = function (state, title, url) {
      if (url) {
        var resolved = resolveAgainstTarget(String(url));
        if (resolved) {
          currentTargetUrl = resolved;
          postToParent('page:url-change', { url: currentTargetUrl, title: document.title });
          return origReplaceState(state, title, '/proxy?url=' + encodeURIComponent(currentTargetUrl));
        }
      }
      return origReplaceState(state, title, url);
    };
    window.addEventListener('popstate', function () {
      try {
        var u = new URL(window.location.href);
        if (u.pathname === '/proxy' && u.searchParams.get('url')) {
          currentTargetUrl = u.searchParams.get('url');
          postToParent('page:url-change', { url: currentTargetUrl, title: document.title });
        }
      } catch (_) {}
    });
  }

  // Intercept link clicks & form submissions
  document.addEventListener('click', function (ev) {
    if (pickerActive) return;
    var anchor = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!anchor) return;
    var rawHref = anchor.getAttribute('href') || '';
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:')) return;
    if (anchor.target === '_blank') {
      anchor.removeAttribute('target');
    }
    var proxied = toProxyUrl(rawHref);
    if (proxied && proxied !== rawHref) {
      ev.preventDefault();
      window.location.href = proxied;
    } else if (proxied && proxied.startsWith('/proxy?url=')) {
      ev.preventDefault();
      window.location.href = proxied;
    }
  }, true);

  document.addEventListener('submit', function (ev) {
    var form = ev.target;
    if (!form || form.tagName !== 'FORM') return;
    var actionAttr = form.getAttribute('action') || currentTargetUrl;
    var method = (form.getAttribute('method') || 'GET').toUpperCase();
    var targetResolved = resolveAgainstTarget(actionAttr) || currentTargetUrl;

    if (method === 'GET') {
      ev.preventDefault();
      try {
        var u = new URL(targetResolved);
        var fd = new FormData(form);
        fd.forEach(function (val, key) {
          if (typeof val === 'string') u.searchParams.set(key, val);
        });
        window.location.href = '/proxy?url=' + encodeURIComponent(u.toString());
      } catch (_) {}
    } else {
      form.setAttribute('action', '/proxy?url=' + encodeURIComponent(targetResolved));
    }
  }, true);

  // 4. DOM Inspector & Element Picker
  var nodeMap = new Map();
  var nodeReverseMap = new WeakMap();
  var nextNodeId = 1;

  function getNodeId(el) {
    if (nodeReverseMap.has(el)) return nodeReverseMap.get(el);
    var id = 'n' + nextNodeId++;
    nodeReverseMap.set(el, id);
    nodeMap.set(id, el);
    return id;
  }

  function serializeDomTree(el, depth) {
    if (!el || el.nodeType !== 1) return null;
    if (el.id === '__devbrowser_highlight__' || el.id === '__devbrowser_badge__') return null;
    depth = depth || 0;
    var nodeId = getNodeId(el);
    var attrs = [];
    for (var i = 0; i < Math.min(el.attributes.length, 8); i++) {
      var a = el.attributes[i];
      attrs.push({ name: a.name, value: a.value.slice(0, 80) });
    }
    var children = [];
    if (depth < 5) {
      var childEls = el.children;
      for (var j = 0; j < Math.min(childEls.length, 40); j++) {
        var c = serializeDomTree(childEls[j], depth + 1);
        if (c) children.push(c);
      }
    }
    var directText = '';
    for (var k = 0; k < el.childNodes.length; k++) {
      if (el.childNodes[k].nodeType === 3) {
        directText += el.childNodes[k].textContent;
      }
    }
    return {
      nodeId: nodeId,
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      className: typeof el.className === 'string' ? el.className : '',
      attrs: attrs,
      text: directText.trim().slice(0, 80),
      childCount: el.children.length,
      children: children,
    };
  }

  function getElementDetails(el) {
    if (!el || el.nodeType !== 1) return null;
    var nodeId = getNodeId(el);
    var cs = window.getComputedStyle(el);
    var rect = el.getBoundingClientRect();
    var attrs = {};
    for (var i = 0; i < el.attributes.length; i++) {
      attrs[el.attributes[i].name] = el.attributes[i].value;
    }
    return {
      nodeId: nodeId,
      tag: el.tagName.toLowerCase(),
      id: el.id || '',
      className: typeof el.className === 'string' ? el.className : '',
      attributes: attrs,
      outerHTML: (el.outerHTML || '').slice(0, 16000),
      innerHTML: (el.innerHTML || '').slice(0, 16000),
      rect: {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
      styles: {
        display: cs.display,
        position: cs.position,
        width: cs.width,
        height: cs.height,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        fontFamily: cs.fontFamily,
        margin: cs.margin,
        padding: cs.padding,
        border: cs.border,
        zIndex: cs.zIndex,
      },
    };
  }

  // Highlight overlay for touch/mouse element picking
  var pickerActive = false;
  var highlightBox = null;
  var highlightBadge = null;

  function ensureOverlay() {
    if (highlightBox) return;
    highlightBox = document.createElement('div');
    highlightBox.id = '__devbrowser_highlight__';
    highlightBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;border:2px solid #58a6ff;background:rgba(88,166,255,0.18);display:none;box-sizing:border-box;';
    highlightBadge = document.createElement('div');
    highlightBadge.id = '__devbrowser_badge__';
    highlightBadge.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;background:#1f6feb;color:#fff;font:11px/1.3 monospace;padding:2px 6px;border-radius:3px;display:none;white-space:nowrap;';
    document.documentElement.appendChild(highlightBox);
    document.documentElement.appendChild(highlightBadge);
  }

  function showHighlight(el) {
    if (!el || el === highlightBox || el === highlightBadge) return;
    ensureOverlay();
    var r = el.getBoundingClientRect();
    highlightBox.style.display = 'block';
    highlightBox.style.left = r.left + 'px';
    highlightBox.style.top = r.top + 'px';
    highlightBox.style.width = r.width + 'px';
    highlightBox.style.height = r.height + 'px';

    var label = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
    highlightBadge.textContent = label;
    highlightBadge.style.display = 'block';
    highlightBadge.style.left = Math.max(4, r.left) + 'px';
    highlightBadge.style.top = (r.top > 24 ? r.top - 22 : r.bottom + 4) + 'px';
  }

  function hideHighlight() {
    if (highlightBox) highlightBox.style.display = 'none';
    if (highlightBadge) highlightBadge.style.display = 'none';
  }

  document.addEventListener('pointermove', function (ev) {
    if (!pickerActive) return;
    var el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (el) showHighlight(el);
  }, true);

  document.addEventListener('click', function (ev) {
    if (!pickerActive) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    var el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (el) {
      showHighlight(el);
      postToParent('dom:picked', getElementDetails(el));
    }
    pickerActive = false;
    postToParent('picker:state', { active: false });
  }, true);

  // 5. Storage Helper
  function readAllStorage() {
    var ls = {};
    var ss = {};
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        ls[k] = localStorage.getItem(k);
      }
    } catch (_) {}
    try {
      for (var j = 0; j < sessionStorage.length; j++) {
        var k2 = sessionStorage.key(j);
        ss[k2] = sessionStorage.getItem(k2);
      }
    } catch (_) {}
    return { localStorage: ls, sessionStorage: ss, documentCookie: document.cookie || '' };
  }

  // 6. Listen for commands from DevBrowser Parent UI
  window.addEventListener('message', function (ev) {
    var data = ev.data;
    if (!data || data.channel !== 'devbrowser-cmd') return;
    var payload = data.payload || {};

    if (data.type === 'console:eval') {
      var evalId = payload.id;
      try {
        var out = (0, eval)(payload.code);
        if (out && typeof out.then === 'function') {
          out.then(function (resolved) {
            postToParent('console:eval-result', { id: evalId, ok: true, result: serializeValue(resolved, 0) });
          }).catch(function (err) {
            postToParent('console:eval-result', { id: evalId, ok: false, result: serializeValue(err, 0) });
          });
        } else {
          postToParent('console:eval-result', { id: evalId, ok: true, result: serializeValue(out, 0) });
        }
      } catch (err) {
        postToParent('console:eval-result', { id: evalId, ok: false, result: serializeValue(err, 0) });
      }
    } else if (data.type === 'dom:get-tree') {
      postToParent('dom:tree', {
        tree: serializeDomTree(document.documentElement, 0),
        title: document.title,
      });
    } else if (data.type === 'dom:inspect-node') {
      var targetEl = nodeMap.get(payload.nodeId);
      if (targetEl) {
        showHighlight(targetEl);
        setTimeout(hideHighlight, 1800);
        postToParent('dom:picked', getElementDetails(targetEl));
      }
    } else if (data.type === 'dom:update-node') {
      var editEl = nodeMap.get(payload.nodeId);
      if (editEl) {
        try {
          if (typeof payload.innerHTML === 'string') {
            editEl.innerHTML = payload.innerHTML;
          }
          if (typeof payload.styleCss === 'string' && payload.styleCss.trim()) {
            editEl.style.cssText += ';' + payload.styleCss;
          }
          if (payload.remove) {
            nodeMap.delete(payload.nodeId);
            editEl.remove();
            hideHighlight();
          } else {
            postToParent('dom:picked', getElementDetails(editEl));
          }
          postToParent('dom:tree', { tree: serializeDomTree(document.documentElement, 0), title: document.title });
        } catch (e) {
          postToParent('console:entry', { level: 'error', args: ['DOM edit error: ' + e.message], timestamp: Date.now() });
        }
      }
    } else if (data.type === 'picker:toggle') {
      pickerActive = Boolean(payload.active);
      if (!pickerActive) hideHighlight();
      postToParent('picker:state', { active: pickerActive });
    } else if (data.type === 'storage:get') {
      postToParent('storage:data', readAllStorage());
    } else if (data.type === 'storage:set') {
      try {
        if (payload.area === 'local') localStorage.setItem(payload.key, payload.value);
        if (payload.area === 'session') sessionStorage.setItem(payload.key, payload.value);
      } catch (_) {}
      postToParent('storage:data', readAllStorage());
    } else if (data.type === 'storage:remove') {
      try {
        if (payload.area === 'local') localStorage.removeItem(payload.key);
        if (payload.area === 'session') sessionStorage.removeItem(payload.key);
      } catch (_) {}
      postToParent('storage:data', readAllStorage());
    } else if (data.type === 'source:get-dom') {
      postToParent('source:dom', {
        url: currentTargetUrl,
        html: '<!DOCTYPE html>\n' + document.documentElement.outerHTML,
      });
    }
  });

  // Notify parent on init and load
  postToParent('page:init', {
    url: currentTargetUrl,
    reqId: INITIAL_REQ_ID,
    title: document.title || currentTargetUrl,
  });

  window.addEventListener('DOMContentLoaded', function () {
    postToParent('page:loaded', {
      url: currentTargetUrl,
      reqId: INITIAL_REQ_ID,
      title: document.title || currentTargetUrl,
    });
    postToParent('dom:tree', {
      tree: serializeDomTree(document.documentElement, 0),
      title: document.title,
    });
  });

  window.addEventListener('load', function () {
    postToParent('page:loaded', {
      url: currentTargetUrl,
      reqId: INITIAL_REQ_ID,
      title: document.title || currentTargetUrl,
    });
  });
})();
