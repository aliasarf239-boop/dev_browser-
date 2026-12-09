(function () {
  'use strict';

  const state = {
    currentUrl: '',
    history: [],
    historyIndex: -1,
    viewportMode: 'desktop-1280',
    activeTab: 'browser',
    splitMode: false,
    pickerActive: false,
    interceptEnabled: false,
    networkEntries: [],
    selectedNetworkId: null,
    overrides: [],
    cookies: [],
    clientStorage: { localStorage: {}, sessionStorage: {}, documentCookie: '' },
    consoleCount: 0,
    domTree: null,
    selectedNodeId: null,
    currentSourceText: '',
    currentSourceUrl: '',
    currentSourceContentType: 'text/html; charset=utf-8',
    showingLiveDomSource: false,
    evalCounter: 1,
  };

  // DOM refs
  const omniboxForm = document.getElementById('omnibox-form');
  const omniboxInput = document.getElementById('omnibox-input');
  const btnBack = document.getElementById('btn-back');
  const btnForward = document.getElementById('btn-forward');
  const btnReload = document.getElementById('btn-reload');
  const btnGoogle = document.getElementById('btn-google');
  const btnQuickSource = document.getElementById('btn-quick-source');
  const btnPickElement = document.getElementById('btn-pick-element');
  const viewportSelect = document.getElementById('viewport-select');
  const uaSelect = document.getElementById('ua-select');
  const btnIntercept = document.getElementById('btn-intercept');
  const btnSplitToggle = document.getElementById('btn-split-toggle');

  const workspace = document.getElementById('workspace');
  const welcomeScreen = document.getElementById('welcome-screen');
  const viewportStage = document.getElementById('viewport-stage');
  const viewportScaler = document.getElementById('viewport-scaler');
  const browserFrame = document.getElementById('browser-frame');
  const statusUrl = document.getElementById('status-url');
  const statusScale = document.getElementById('status-scale');

  const tabBtns = document.querySelectorAll('.tab-btn');
  const panels = document.querySelectorAll('.panel');

  const badgeConsole = document.getElementById('badge-console');
  const badgeNetwork = document.getElementById('badge-network');
  const badgeOverrides = document.getElementById('badge-overrides');

  const domTreeEl = document.getElementById('dom-tree');
  const domInspectorEl = document.getElementById('dom-inspector');
  const elementsTitle = document.getElementById('elements-title');

  const consoleOutput = document.getElementById('console-output');
  const consoleForm = document.getElementById('console-form');
  const consoleInput = document.getElementById('console-input');

  const networkFilter = document.getElementById('network-filter');
  const networkTypeFilter = document.getElementById('network-type-filter');
  const networkListEl = document.getElementById('network-list');
  const networkDetailEl = document.getElementById('network-detail');

  const sourceFileSelect = document.getElementById('source-file-select');
  const sourceSearch = document.getElementById('source-search');
  const sourceMeta = document.getElementById('source-meta');
  const sourceCodeView = document.getElementById('source-code-view');
  const sourceEditorWrap = document.getElementById('source-editor-wrap');
  const sourceEditorTextarea = document.getElementById('source-editor-textarea');

  const overridesListEl = document.getElementById('overrides-list');
  const storageContentEl = document.getElementById('storage-content');

  const modalBackdrop = document.getElementById('modal-backdrop');
  const modalTitle = document.getElementById('modal-title');
  const modalBody = document.getElementById('modal-body');
  const modalClose = document.getElementById('modal-close');
  const toastEl = document.getElementById('toast');

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  async function copyToClipboard(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback for non-HTTPS / LAN origins
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }

  function resetSourceState() {
    state.currentSourceText = '';
    state.currentSourceUrl = '';
    state.currentSourceContentType = 'text/html; charset=utf-8';
    state.showingLiveDomSource = false;
    sourceEditorWrap.classList.add('hidden');
    sourceCodeView.classList.remove('hidden');
  }

  function inferSourceFilename(urlStr, contentType) {
    try {
      const u = new URL(urlStr);
      const base = u.pathname.split('/').filter(Boolean).pop();
      if (base && /\.[a-z0-9]{1,8}$/i.test(base)) return base;
    } catch {}
    const ct = (contentType || '').toLowerCase();
    if (ct.includes('json')) return 'response.json';
    if (ct.includes('javascript')) return 'script.js';
    if (ct.includes('css')) return 'styles.css';
    if (ct.includes('html')) return 'index.html';
    return 'source.txt';
  }

  function escHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function sendToFrame(type, payload) {
    try {
      if (browserFrame.contentWindow) {
        browserFrame.contentWindow.postMessage({ channel: 'devbrowser-cmd', type, payload }, '*');
      }
    } catch (_) {}
  }

  // Normalize Omnibox input into URL or Google Search
  function normalizeInputToUrl(raw) {
    const val = raw.trim();
    if (!val) return 'https://www.google.com';
    if (/^https?:\/\//i.test(val)) return val;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/.*)?$/i.test(val)) {
      return 'http://' + val;
    }
    if (!/\s/.test(val) && /^[a-z0-9-]+(\.[a-z0-9-]+)+([:/?#].*)?$/i.test(val)) {
      return 'https://' + val;
    }
    return 'https://www.google.com/search?q=' + encodeURIComponent(val);
  }

  function navigateTo(rawInput, pushHistory = true) {
    const targetUrl = normalizeInputToUrl(rawInput);
    state.currentUrl = targetUrl;
    resetSourceState();
    omniboxInput.value = targetUrl;
    statusUrl.textContent = 'Loading ' + targetUrl + '...';

    if (pushHistory) {
      state.history = state.history.slice(0, state.historyIndex + 1);
      state.history.push(targetUrl);
      state.historyIndex = state.history.length - 1;
    }

    welcomeScreen.classList.add('hidden');
    viewportStage.classList.remove('hidden');
    switchTab('browser');
    applyViewportScale();
    browserFrame.src = '/proxy?url=' + encodeURIComponent(targetUrl);
  }

  // Tab & Split-view management
  function switchTab(tabName) {
    state.activeTab = tabName;
    tabBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    panels.forEach((p) => {
      p.classList.toggle('active', p.id === 'panel-' + tabName);
    });
    if (tabName === 'browser') {
      setTimeout(applyViewportScale, 30);
    }
    if (tabName === 'sources') {
      refreshSourcesPanel();
    }
    if (tabName === 'elements') {
      sendToFrame('dom:get-tree', {});
    }
    if (tabName === 'storage') {
      sendToFrame('storage:get', {});
      renderStoragePanel();
    }
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  btnSplitToggle.addEventListener('click', () => {
    state.splitMode = !state.splitMode;
    workspace.classList.toggle('split-mode', state.splitMode);
    btnSplitToggle.classList.toggle('active', state.splitMode);
    if (state.splitMode && state.activeTab === 'browser') {
      switchTab('network');
    }
    setTimeout(applyViewportScale, 30);
  });

  // Desktop Viewport Emulation & Scaling for Phone screens
  function applyViewportScale() {
    if (viewportStage.classList.contains('hidden')) return;
    const stageRect = viewportStage.getBoundingClientRect();
    const availW = Math.max(240, stageRect.width);
    const availH = Math.max(240, stageRect.height);

    let targetW = availW;
    if (state.viewportMode === 'desktop-1280') targetW = 1280;
    else if (state.viewportMode === 'desktop-1440') targetW = 1440;
    else if (state.viewportMode === 'tablet-768') targetW = 768;

    if (state.viewportMode === 'mobile-fit' || availW >= targetW) {
      viewportStage.style.overflow = 'auto';
      viewportScaler.style.position = 'static';
      viewportScaler.style.width = '100%';
      viewportScaler.style.height = '100%';
      viewportScaler.style.transform = 'none';
      statusScale.textContent = `${Math.round(availW)}×${Math.round(availH)} (100%)`;
    } else {
      const scale = availW / targetW;
      const targetH = Math.ceil(availH / scale);
      viewportStage.style.overflow = 'hidden';
      viewportScaler.style.position = 'absolute';
      viewportScaler.style.top = '0';
      viewportScaler.style.left = '0';
      viewportScaler.style.width = targetW + 'px';
      viewportScaler.style.height = targetH + 'px';
      viewportScaler.style.transform = `scale(${scale})`;
      statusScale.textContent = `${targetW}×${targetH} (${Math.round(scale * 100)}%)`;
    }
  }

  window.addEventListener('resize', applyViewportScale);
  viewportSelect.addEventListener('change', () => {
    state.viewportMode = viewportSelect.value;
    applyViewportScale();
  });

  // Top Bar actions
  omniboxForm.addEventListener('submit', (e) => {
    e.preventDefault();
    navigateTo(omniboxInput.value);
  });

  btnBack.addEventListener('click', () => {
    if (state.historyIndex > 0) {
      state.historyIndex--;
      navigateTo(state.history[state.historyIndex], false);
    }
  });

  btnForward.addEventListener('click', () => {
    if (state.historyIndex < state.history.length - 1) {
      state.historyIndex++;
      navigateTo(state.history[state.historyIndex], false);
    }
  });

  btnReload.addEventListener('click', () => {
    if (state.currentUrl) {
      navigateTo(state.currentUrl, false);
    }
  });

  btnGoogle.addEventListener('click', () => {
    const val = omniboxInput.value.trim();
    if (!val || /^https?:\/\//i.test(val) || val === state.currentUrl) {
      navigateTo('https://www.google.com');
    } else {
      navigateTo('https://www.google.com/search?q=' + encodeURIComponent(val));
    }
  });

  btnQuickSource.addEventListener('click', () => {
    switchTab('sources');
  });

  document.querySelectorAll('.quick-btn').forEach((btn) => {
    btn.addEventListener('click', () => navigateTo(btn.dataset.url));
  });

  // UA Profile & Intercept toggles
  uaSelect.addEventListener('change', async () => {
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uaProfile: uaSelect.value }),
    });
    showToast('User-Agent updated: ' + uaSelect.options[uaSelect.selectedIndex].text);
    if (state.currentUrl) navigateTo(state.currentUrl, false);
  });

  function updateInterceptButton() {
    btnIntercept.textContent = state.interceptEnabled ? 'Intercept: ON' : 'Intercept: OFF';
    btnIntercept.classList.toggle('intercept-on', state.interceptEnabled);
  }

  btnIntercept.addEventListener('click', async () => {
    state.interceptEnabled = !state.interceptEnabled;
    updateInterceptButton();
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ interceptEnabled: state.interceptEnabled }),
    });
    showToast(
      state.interceptEnabled
        ? 'Response Breakpoint ON: incoming responses will pause for editing'
        : 'Response Breakpoint OFF'
    );
  });

  function togglePicker(force) {
    state.pickerActive = force !== undefined ? force : !state.pickerActive;
    btnPickElement.classList.toggle('active', state.pickerActive);
    sendToFrame('picker:toggle', { active: state.pickerActive });
    if (state.pickerActive) {
      switchTab('browser');
      showToast('Tap any element on the webpage to inspect it');
    }
  }

  btnPickElement.addEventListener('click', () => togglePicker());
  document.getElementById('btn-pick-from-elements').addEventListener('click', () => togglePicker(true));
  document.getElementById('btn-refresh-dom').addEventListener('click', () => sendToFrame('dom:get-tree', {}));

  // Receive messages from injected devtools-hook.js
  window.addEventListener('message', (ev) => {
    const data = ev.data;
    if (!data || data.channel !== 'devbrowser') return;
    const payload = data.payload || {};

    if (data.type === 'page:init' || data.type === 'page:loaded' || data.type === 'page:url-change') {
      if (payload.url) {
        if (data.type === 'page:init' && payload.url !== state.currentSourceUrl) {
          resetSourceState();
        }
        state.currentUrl = payload.url;
        omniboxInput.value = payload.url;
        statusUrl.textContent = (payload.title ? payload.title + ' — ' : '') + payload.url;
        elementsTitle.textContent = payload.title || payload.url;
      }
      if (data.type === 'page:loaded' && state.activeTab === 'sources') {
        refreshSourcesPanel();
      }
    } else if (data.type === 'console:entry') {
      appendConsoleRow(payload.level || 'log', (payload.args || []).join(' '));
    } else if (data.type === 'console:eval-result') {
      appendConsoleRow(payload.ok ? 'result' : 'error', (payload.ok ? '← ' : '✖ ') + payload.result);
    } else if (data.type === 'dom:tree') {
      state.domTree = payload.tree;
      renderDomTree();
    } else if (data.type === 'dom:picked') {
      renderElementInspector(payload);
      if (!state.splitMode && state.activeTab === 'browser') {
        switchTab('elements');
      }
    } else if (data.type === 'picker:state') {
      state.pickerActive = Boolean(payload.active);
      btnPickElement.classList.toggle('active', state.pickerActive);
    } else if (data.type === 'storage:data') {
      state.clientStorage = payload;
      renderStoragePanel();
    } else if (data.type === 'source:dom') {
      state.currentSourceUrl = payload.url || state.currentUrl;
      state.currentSourceText = payload.html || '';
      state.showingLiveDomSource = true;
      renderSourceView();
    }
  });

  // Console UI
  function appendConsoleRow(level, text) {
    const row = document.createElement('div');
    row.className = 'console-row ' + level;
    row.textContent = text;
    consoleOutput.appendChild(row);
    consoleOutput.scrollTop = consoleOutput.scrollHeight;
    if (level !== 'input' && level !== 'result') {
      state.consoleCount++;
      badgeConsole.textContent = String(state.consoleCount);
      badgeConsole.classList.remove('hidden');
    }
  }

  consoleForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = consoleInput.value.trim();
    if (!code) return;
    appendConsoleRow('input', '> ' + code);
    sendToFrame('console:eval', { id: state.evalCounter++, code });
    consoleInput.value = '';
  });

  document.getElementById('btn-clear-console').addEventListener('click', () => {
    consoleOutput.innerHTML = '';
    state.consoleCount = 0;
    badgeConsole.classList.add('hidden');
  });

  document.querySelectorAll('.chip-btn').forEach((chip) => {
    chip.addEventListener('click', () => {
      const code = chip.dataset.js;
      appendConsoleRow('input', '> ' + code);
      sendToFrame('console:eval', { id: state.evalCounter++, code });
    });
  });

  // DOM Tree & Element Inspector
  function renderDomTree() {
    if (!state.domTree) {
      domTreeEl.innerHTML = '<div class="muted">No DOM loaded yet.</div>';
      return;
    }
    domTreeEl.innerHTML = buildDomNodeHtml(state.domTree, 0);
    domTreeEl.querySelectorAll('.dom-line').forEach((el) => {
      el.addEventListener('click', () => {
        domTreeEl.querySelectorAll('.dom-line.selected').forEach((n) => n.classList.remove('selected'));
        el.classList.add('selected');
        state.selectedNodeId = el.dataset.nodeId;
        sendToFrame('dom:inspect-node', { nodeId: state.selectedNodeId });
      });
    });
  }

  function buildDomNodeHtml(node, depth) {
    if (!node) return '';
    const attrs = (node.attrs || [])
      .map((a) => ` <span class="dom-attr-k">${escHtml(a.name)}</span>=<span class="dom-attr-v">"${escHtml(a.value)}"</span>`)
      .join('');
    const selClass = node.nodeId === state.selectedNodeId ? ' selected' : '';
    const textPreview = node.text ? ` <span class="muted">${escHtml(node.text.slice(0, 40))}</span>` : '';
    const childrenHtml = (node.children || []).map((c) => buildDomNodeHtml(c, depth + 1)).join('');
    return `
      <div class="dom-node" style="padding-left:${depth === 0 ? 0 : 14}px">
        <div class="dom-line${selClass}" data-node-id="${escHtml(node.nodeId)}">
          &lt;<span class="dom-tag">${escHtml(node.tag)}</span>${attrs}&gt;${textPreview}
        </div>
        ${childrenHtml}
      </div>
    `;
  }

  function renderElementInspector(el) {
    if (!el) return;
    state.selectedNodeId = el.nodeId;
    const styleRows = Object.entries(el.styles || {})
      .map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`)
      .join('');
    domInspectorEl.innerHTML = `
      <div class="row-gap wrap" style="margin-bottom:8px;">
        <strong>&lt;${escHtml(el.tag)}&gt;</strong>
        <span class="muted small">${el.rect.width}×${el.rect.height} at (${el.rect.x}, ${el.rect.y})</span>
      </div>
      <div class="field-group" style="margin-bottom:8px;">
        <label>Edit innerHTML</label>
        <textarea id="dom-edit-inner" class="input-sm code-font" rows="3">${escHtml(el.innerHTML)}</textarea>
      </div>
      <div class="field-group" style="margin-bottom:8px;">
        <label>Add Inline CSS (e.g. background: yellow; color: black)</label>
        <input id="dom-edit-style" class="input-sm code-font" placeholder="color: red; border: 2px solid lime;" />
      </div>
      <div class="row-gap" style="margin-bottom:10px;">
        <button id="btn-dom-apply" class="btn-sm primary">Apply Live Edit</button>
        <button id="btn-dom-remove" class="btn-sm danger">Remove Element</button>
      </div>
      <details open>
        <summary class="small" style="cursor:pointer;font-weight:600;margin-bottom:4px;">Computed Styles</summary>
        <table class="kv-table code-font">${styleRows}</table>
      </details>
    `;

    document.getElementById('btn-dom-apply').addEventListener('click', () => {
      sendToFrame('dom:update-node', {
        nodeId: el.nodeId,
        innerHTML: document.getElementById('dom-edit-inner').value,
        styleCss: document.getElementById('dom-edit-style').value,
      });
      showToast('DOM updated');
    });

    document.getElementById('btn-dom-remove').addEventListener('click', () => {
      sendToFrame('dom:update-node', { nodeId: el.nodeId, remove: true });
      domInspectorEl.innerHTML = '<div class="muted small">Element removed.</div>';
    });
  }

  // Network Panel
  function statusClass(status) {
    if (status >= 200 && status < 300) return 'net-status-2xx';
    if (status >= 300 && status < 400) return 'net-status-3xx';
    return 'net-status-4xx';
  }

  function renderNetworkList() {
    const q = networkFilter.value.trim().toLowerCase();
    const typeFilter = networkTypeFilter.value;
    const filtered = state.networkEntries.filter((e) => {
      if (typeFilter !== 'all' && e.type !== typeFilter) return false;
      if (!q) return true;
      return (
        e.url.toLowerCase().includes(q) ||
        String(e.status).includes(q) ||
        e.method.toLowerCase().includes(q)
      );
    });

    badgeNetwork.textContent = String(state.networkEntries.length);

    if (filtered.length === 0) {
      networkListEl.innerHTML = '<div class="muted" style="padding:14px;">No captured requests yet. Open any website to inspect &amp; edit responses.</div>';
      return;
    }

    networkListEl.innerHTML = filtered
      .map((e) => {
        const mod = e.modifiedBy ? `<span class="net-mod-badge">${escHtml(e.modifiedBy)}</span>` : '';
        const sel = e.id === state.selectedNetworkId ? ' selected' : '';
        return `
          <div class="net-row${sel}" data-id="${escHtml(e.id)}">
            <span>${escHtml(e.method)}</span>
            <span class="${statusClass(e.status)}">${escHtml(e.status)}</span>
            <span class="net-url" title="${escHtml(e.url)}">${escHtml(e.url)}${mod}</span>
            <span class="muted">${e.durationMs}ms</span>
          </div>
        `;
      })
      .join('');

    networkListEl.querySelectorAll('.net-row').forEach((row) => {
      row.addEventListener('click', () => selectNetworkEntry(row.dataset.id));
    });
  }

  async function selectNetworkEntry(id) {
    state.selectedNetworkId = id;
    renderNetworkList();
    const resp = await fetch('/api/network/' + encodeURIComponent(id));
    if (!resp.ok) return;
    const entry = await resp.json();
    networkDetailEl.classList.remove('hidden');

    const reqHeadersStr = JSON.stringify(entry.requestHeaders || {}, null, 2);
    const resHeadersStr = JSON.stringify(entry.responseHeaders || {}, null, 2);

    networkDetailEl.innerHTML = `
      <div class="row-gap wrap" style="justify-content:space-between;margin-bottom:8px;">
        <div>
          <strong>${escHtml(entry.method)} ${escHtml(entry.status)}</strong>
          <span class="muted small">(${entry.size} bytes, ${entry.durationMs}ms)</span>
        </div>
        <div class="row-gap wrap">
          <button id="btn-edit-response" class="btn-sm primary">Edit Response</button>
          <button id="btn-replay-request" class="btn-sm">Replay</button>
          <button id="btn-copy-curl" class="btn-sm">cURL</button>
          <button id="btn-view-in-sources" class="btn-sm">View Source</button>
          <button id="btn-close-net-detail" class="btn-sm">&times;</button>
        </div>
      </div>
      <div class="small code-font" style="word-break:break-all;margin-bottom:8px;color:var(--accent);">${escHtml(entry.url)}</div>
      <details open>
        <summary class="small" style="cursor:pointer;font-weight:600;">Response Body</summary>
        <pre class="code-font" style="background:var(--bg);padding:8px;border-radius:6px;overflow:auto;max-height:220px;white-space:pre-wrap;word-break:break-word;">${escHtml((entry.responseBody || '').slice(0, 40000))}</pre>
      </details>
      <details>
        <summary class="small" style="cursor:pointer;font-weight:600;margin-top:6px;">Response Headers</summary>
        <pre class="code-font" style="background:var(--bg);padding:8px;border-radius:6px;overflow:auto;">${escHtml(resHeadersStr)}</pre>
      </details>
      <details>
        <summary class="small" style="cursor:pointer;font-weight:600;margin-top:6px;">Request Headers &amp; Body</summary>
        <pre class="code-font" style="background:var(--bg);padding:8px;border-radius:6px;overflow:auto;">${escHtml(reqHeadersStr)}${entry.requestBody ? '\n\n' + escHtml(entry.requestBody) : ''}</pre>
      </details>
    `;

    document.getElementById('btn-close-net-detail').addEventListener('click', () => {
      networkDetailEl.classList.add('hidden');
      state.selectedNetworkId = null;
      renderNetworkList();
    });

    document.getElementById('btn-edit-response').addEventListener('click', () => {
      openResponseEditorModal({
        mode: 'override',
        url: entry.url,
        method: entry.method,
        status: entry.status,
        headers: entry.responseHeaders || {},
        body: entry.responseBody || '',
      });
    });

    document.getElementById('btn-replay-request').addEventListener('click', async () => {
      const r = await fetch(`/api/network/${encodeURIComponent(entry.id)}/replay`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (r.ok) {
        const data = await r.json();
        showToast('Replayed -> HTTP ' + data.entry.status);
      }
    });

    document.getElementById('btn-copy-curl').addEventListener('click', async () => {
      const hdrs = Object.entries(entry.requestHeaders || {})
        .map(([k, v]) => `-H ${JSON.stringify(k + ': ' + v)}`)
        .join(' ');
      const bodyPart = entry.requestBody ? ` --data ${JSON.stringify(entry.requestBody)}` : '';
      const cmd = `curl -X ${entry.method} ${JSON.stringify(entry.url)} ${hdrs}${bodyPart}`;
      const ok = await copyToClipboard(cmd);
      showToast(ok ? 'cURL copied' : 'Copy failed (clipboard blocked)');
    });

    document.getElementById('btn-view-in-sources').addEventListener('click', () => {
      state.currentSourceUrl = entry.url;
      state.currentSourceText = entry.responseBody || '';
      state.currentSourceContentType = entry.contentType || 'text/html; charset=utf-8';
      state.showingLiveDomSource = false;
      switchTab('sources');
      renderSourceView();
    });
  }

  networkFilter.addEventListener('input', renderNetworkList);
  networkTypeFilter.addEventListener('change', renderNetworkList);
  document.getElementById('btn-clear-network').addEventListener('click', async () => {
    await fetch('/api/network', { method: 'DELETE' });
    state.networkEntries = [];
    state.selectedNetworkId = null;
    networkDetailEl.classList.add('hidden');
    renderNetworkList();
  });

  // Response Editor & Breakpoint Modal
  function openModal(title, htmlContent) {
    modalTitle.textContent = title;
    modalBody.innerHTML = htmlContent;
    modalBackdrop.classList.remove('hidden');
  }

  function closeModal() {
    modalBackdrop.classList.add('hidden');
    modalBody.innerHTML = '';
  }

  modalClose.addEventListener('click', closeModal);

  function openResponseEditorModal(opts) {
    const isBreakpoint = opts.mode === 'breakpoint';
    const title = isBreakpoint ? 'Paused Response (Breakpoint)' : 'Edit Response & Save Override Rule';
    const headersText = JSON.stringify(opts.headers || { 'content-type': 'text/html; charset=utf-8' }, null, 2);

    openModal(title, `
      <div class="field-group">
        <label>URL Pattern</label>
        <input id="ed-pattern" class="input-sm code-font" value="${escHtml(opts.url || '')}" ${isBreakpoint ? 'readonly' : ''} />
      </div>
      ${isBreakpoint ? '' : `
      <div class="row-gap">
        <div class="field-group grow">
          <label>Match Type</label>
          <select id="ed-match-type" class="input-sm">
            <option value="exact">Exact URL</option>
            <option value="contains">URL Contains</option>
            <option value="regex">Regex</option>
          </select>
        </div>
        <div class="field-group grow">
          <label>Method</label>
          <select id="ed-method" class="input-sm">
            <option value="ALL">ALL</option>
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
        </div>
      </div>`}
      <div class="row-gap">
        <div class="field-group" style="width:110px;">
          <label>HTTP Status</label>
          <input id="ed-status" type="number" class="input-sm code-font" value="${escHtml(opts.status || 200)}" />
        </div>
        <div class="field-group grow" style="align-self:flex-end;">
          <button id="ed-pretty-json" type="button" class="btn-sm">Format JSON Body</button>
        </div>
      </div>
      <div class="field-group">
        <label>Response Headers (JSON)</label>
        <textarea id="ed-headers" class="input-sm code-font" rows="4">${escHtml(headersText)}</textarea>
      </div>
      <div class="field-group">
        <label>Response Body</label>
        <textarea id="ed-body" class="textarea-lg code-font">${escHtml(opts.body || '')}</textarea>
      </div>
      <div class="row-gap wrap">
        ${isBreakpoint ? `
          <button id="bp-release-edited" class="btn-sm primary">Release Edited Response</button>
          <button id="bp-passthrough" class="btn-sm">Pass Through Unchanged</button>
          <button id="bp-drop" class="btn-sm danger">Drop Request</button>
        ` : `
          <button id="ov-save-reload" class="btn-sm primary">Save Override &amp; Reload Page</button>
          <button id="ov-save" class="btn-sm">Save Rule Only</button>
        `}
      </div>
    `);

    if (!isBreakpoint && opts.method) {
      const mSel = document.getElementById('ed-method');
      if ([...mSel.options].some((o) => o.value === opts.method)) mSel.value = opts.method;
    }

    document.getElementById('ed-pretty-json').addEventListener('click', () => {
      const bodyEl = document.getElementById('ed-body');
      try {
        bodyEl.value = JSON.stringify(JSON.parse(bodyEl.value), null, 2);
      } catch {
        showToast('Body is not valid JSON');
      }
    });

    if (isBreakpoint) {
      const resolveBp = async (action) => {
        let parsedHeaders = opts.headers;
        try {
          parsedHeaders = JSON.parse(document.getElementById('ed-headers').value);
        } catch {
          showToast('Invalid Headers JSON');
          return;
        }
        await fetch(`/api/breakpoints/${encodeURIComponent(opts.breakpointId)}/resolve`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            action,
            status: Number(document.getElementById('ed-status').value) || 200,
            headers: parsedHeaders,
            body: document.getElementById('ed-body').value,
          }),
        });
        closeModal();
      };
      document.getElementById('bp-release-edited').addEventListener('click', () => resolveBp('edited'));
      document.getElementById('bp-passthrough').addEventListener('click', () => resolveBp('passthrough'));
      document.getElementById('bp-drop').addEventListener('click', () => resolveBp('drop'));
    } else {
      const saveOverride = async (reloadAfter) => {
        let parsedHeaders;
        try {
          parsedHeaders = JSON.parse(document.getElementById('ed-headers').value);
        } catch {
          showToast('Invalid Headers JSON');
          return;
        }
        const pattern = document.getElementById('ed-pattern').value.trim();
        if (!pattern) {
          showToast('Pattern is required');
          return;
        }
        const r = await fetch('/api/overrides', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: opts.ruleId,
            pattern,
            matchType: document.getElementById('ed-match-type').value,
            method: document.getElementById('ed-method').value,
            status: Number(document.getElementById('ed-status').value) || 200,
            headers: parsedHeaders,
            body: document.getElementById('ed-body').value,
            enabled: true,
          }),
        });
        if (r.ok) {
          closeModal();
          showToast('Response override saved');
          loadOverrides();
          if (reloadAfter && state.currentUrl) {
            navigateTo(state.currentUrl, false);
          }
        }
      };
      document.getElementById('ov-save-reload').addEventListener('click', () => saveOverride(true));
      document.getElementById('ov-save').addEventListener('click', () => saveOverride(false));
    }
  }

  // Sources Panel
  function renderSourceFileOptions(textEntries) {
    sourceFileSelect.innerHTML = textEntries.length
      ? textEntries
          .map(
            (e) =>
              `<option value="${escHtml(e.id)}" ${e.url === state.currentSourceUrl ? 'selected' : ''}>[${escHtml(e.type)}] ${escHtml(e.url)}</option>`
          )
          .join('')
      : '<option value="">No source files captured yet</option>';
  }

  async function refreshSourcesPanel() {
    const textEntries = state.networkEntries.filter((e) => !e.isBinary);
    renderSourceFileOptions(textEntries);

    if (!state.currentSourceText && textEntries.length > 0) {
      const docEntry =
        textEntries.find((e) => e.type === 'document' && e.url === state.currentUrl) ||
        textEntries.find((e) => e.type === 'document') ||
        textEntries[0];
      await loadSourceByNetworkId(docEntry.id);
    } else if (!state.currentSourceText && state.currentUrl) {
      const r = await fetch('/api/source?url=' + encodeURIComponent(state.currentUrl));
      if (r.ok) {
        const d = await r.json();
        state.currentSourceUrl = d.url;
        state.currentSourceText = d.source || '';
        state.currentSourceContentType = d.contentType || 'text/html; charset=utf-8';
        renderSourceView();
      }
    } else {
      renderSourceView();
    }
  }

  async function loadSourceByNetworkId(id) {
    if (!id) return;
    const r = await fetch('/api/network/' + encodeURIComponent(id));
    if (!r.ok) return;
    const entry = await r.json();
    state.currentSourceUrl = entry.url;
    state.currentSourceText = entry.responseBody || '';
    state.currentSourceContentType = entry.contentType || 'text/html; charset=utf-8';
    state.showingLiveDomSource = false;
    renderSourceFileOptions(state.networkEntries.filter((e) => !e.isBinary));
    renderSourceView();
  }

  sourceFileSelect.addEventListener('change', () => {
    loadSourceByNetworkId(sourceFileSelect.value);
  });

  function renderSourceView() {
    const q = sourceSearch.value.trim();
    const lines = (state.currentSourceText || '').split('\n');
    let matchCount = 0;
    const numbered = lines.map((line, i) => {
      const num = String(i + 1).padStart(4, ' ');
      if (q && line.toLowerCase().includes(q.toLowerCase())) {
        matchCount++;
        return `${num} | >>> ${line}`;
      }
      return `${num} | ${line}`;
    });
    sourceCodeView.textContent = numbered.join('\n') || '// Open a website to view its HTML, CSS, JS, or JSON source code.';
    sourceMeta.textContent = `${lines.length} lines` + (q ? ` • ${matchCount} matches` : '') + (state.showingLiveDomSource ? ' • Live DOM' : '');
  }

  sourceSearch.addEventListener('input', renderSourceView);

  document.getElementById('btn-source-dom').addEventListener('click', () => {
    sendToFrame('source:get-dom', {});
    showToast('Fetched live rendered DOM HTML');
  });

  document.getElementById('btn-source-beautify').addEventListener('click', () => {
    const raw = state.currentSourceText || '';
    try {
      state.currentSourceText = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      // Lightweight HTML/XML tag line formatter
      state.currentSourceText = raw.replace(/>\s*</g, '>\n<');
    }
    renderSourceView();
  });

  document.getElementById('btn-source-copy').addEventListener('click', async () => {
    const ok = await copyToClipboard(state.currentSourceText || '');
    showToast(ok ? 'Source code copied' : 'Copy failed');
  });

  document.getElementById('btn-source-download').addEventListener('click', () => {
    const blob = new Blob([state.currentSourceText || ''], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = inferSourceFilename(state.currentSourceUrl || state.currentUrl, state.currentSourceContentType);
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById('btn-source-edit-apply').addEventListener('click', () => {
    sourceEditorTextarea.value = state.currentSourceText || '';
    sourceCodeView.classList.add('hidden');
    sourceEditorWrap.classList.remove('hidden');
  });

  document.getElementById('btn-source-cancel-edit').addEventListener('click', () => {
    sourceEditorWrap.classList.add('hidden');
    sourceCodeView.classList.remove('hidden');
  });

  document.getElementById('btn-source-save-reload').addEventListener('click', async () => {
    const targetUrl = state.currentSourceUrl || state.currentUrl;
    if (!targetUrl) {
      showToast('No URL loaded');
      return;
    }
    const edited = sourceEditorTextarea.value;
    const contentType = state.showingLiveDomSource
      ? 'text/html; charset=utf-8'
      : state.currentSourceContentType || 'text/html; charset=utf-8';
    await fetch('/api/overrides', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pattern: targetUrl,
        matchType: 'exact',
        method: 'GET',
        status: 200,
        headers: { 'content-type': contentType },
        body: edited,
        enabled: true,
      }),
    });
    state.currentSourceText = edited;
    sourceEditorWrap.classList.add('hidden');
    sourceCodeView.classList.remove('hidden');
    renderSourceView();
    loadOverrides();
    navigateTo(state.currentUrl || targetUrl, false);
    showToast('Source override saved & reloaded');
  });

  // Overrides Panel
  async function loadOverrides() {
    const r = await fetch('/api/overrides');
    if (!r.ok) return;
    const d = await r.json();
    state.overrides = d.overrides || [];
    renderOverrides();
  }

  function renderOverrides() {
    const activeCount = state.overrides.filter((o) => o.enabled).length;
    badgeOverrides.textContent = String(activeCount);
    badgeOverrides.classList.toggle('hidden', activeCount === 0);

    if (state.overrides.length === 0) {
      overridesListEl.innerHTML = '<div class="muted">No override rules yet. Select any Network response and tap "Edit Response" to create one.</div>';
      return;
    }

    overridesListEl.innerHTML = state.overrides
      .map(
        (rule) => `
      <div class="card-item">
        <div class="row-gap wrap" style="justify-content:space-between;">
          <div>
            <strong>[${escHtml(rule.method)} ${escHtml(rule.status)}]</strong>
            <span class="small muted">(${escHtml(rule.matchType)})</span>
          </div>
          <div class="row-gap">
            <button class="btn-sm" data-toggle-rule="${escHtml(rule.id)}">${rule.enabled ? 'Enabled' : 'Disabled'}</button>
            <button class="btn-sm" data-edit-rule="${escHtml(rule.id)}">Edit</button>
            <button class="btn-sm danger" data-del-rule="${escHtml(rule.id)}">Delete</button>
          </div>
        </div>
        <div class="code-font small" style="margin-top:6px;word-break:break-all;color:var(--accent);">${escHtml(rule.pattern)}</div>
      </div>`
      )
      .join('');

    overridesListEl.querySelectorAll('[data-toggle-rule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const rule = state.overrides.find((o) => o.id === btn.dataset.toggleRule);
        if (!rule) return;
        await fetch('/api/overrides', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...rule, enabled: !rule.enabled }),
        });
        loadOverrides();
      });
    });

    overridesListEl.querySelectorAll('[data-edit-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rule = state.overrides.find((o) => o.id === btn.dataset.editRule);
        if (!rule) return;
        openResponseEditorModal({
          mode: 'override',
          ruleId: rule.id,
          url: rule.pattern,
          method: rule.method,
          status: rule.status,
          headers: rule.headers,
          body: rule.body,
        });
      });
    });

    overridesListEl.querySelectorAll('[data-del-rule]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await fetch('/api/overrides/' + encodeURIComponent(btn.dataset.delRule), { method: 'DELETE' });
        loadOverrides();
      });
    });
  }

  document.getElementById('btn-new-override').addEventListener('click', () => {
    openResponseEditorModal({
      mode: 'override',
      url: state.currentUrl || 'https://example.com',
      method: 'GET',
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
      body: '<h1>Modified by DevBrowser</h1>',
    });
  });

  // Storage & Cookies Panel
  async function loadCookies() {
    const r = await fetch('/api/cookies');
    if (!r.ok) return;
    const d = await r.json();
    state.cookies = d.cookies || [];
    renderStoragePanel();
  }

  function renderStoragePanel() {
    const lsRows = Object.entries(state.clientStorage.localStorage || {})
      .map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`)
      .join('') || '<tr><td colspan="2" class="muted">Empty</td></tr>';

    const ssRows = Object.entries(state.clientStorage.sessionStorage || {})
      .map(([k, v]) => `<tr><td>${escHtml(k)}</td><td>${escHtml(v)}</td></tr>`)
      .join('') || '<tr><td colspan="2" class="muted">Empty</td></tr>';

    const cookieRows = (state.cookies || [])
      .map(
        (c) => `
      <tr>
        <td>${escHtml(c.domain)}</td>
        <td>${escHtml(c.name)}</td>
        <td>${escHtml((c.value || '').slice(0, 60))}</td>
        <td><button class="btn-sm danger" data-del-cookie="${escHtml(c.id)}">&times;</button></td>
      </tr>`
      )
      .join('') || '<tr><td colspan="4" class="muted">No cookies in server jar</td></tr>';

    storageContentEl.innerHTML = `
      <div class="card-item">
        <strong>Server Proxy Cookie Jar (${state.cookies.length})</strong>
        <p class="muted small" style="margin:4px 0 8px;">Cookies captured from websites or imported for authenticated Google/app sessions.</p>
        <table class="kv-table code-font">
          <thead><tr><th>Domain</th><th>Name</th><th>Value</th><th></th></tr></thead>
          <tbody>${cookieRows}</tbody>
        </table>
      </div>
      <div class="card-item">
        <strong>localStorage (Current Page)</strong>
        <table class="kv-table code-font"><tbody>${lsRows}</tbody></table>
      </div>
      <div class="card-item">
        <strong>sessionStorage (Current Page)</strong>
        <table class="kv-table code-font"><tbody>${ssRows}</tbody></table>
      </div>
    `;

    storageContentEl.querySelectorAll('[data-del-cookie]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await fetch('/api/cookies/' + encodeURIComponent(btn.dataset.delCookie), { method: 'DELETE' });
        loadCookies();
      });
    });
  }

  document.getElementById('btn-refresh-storage').addEventListener('click', () => {
    sendToFrame('storage:get', {});
    loadCookies();
  });

  document.getElementById('btn-clear-cookies').addEventListener('click', async () => {
    await fetch('/api/cookies', { method: 'DELETE' });
    loadCookies();
    showToast('Cookie jar cleared');
  });

  document.getElementById('btn-import-cookies').addEventListener('click', () => {
    openModal('Import Cookies (e.g. Google / Session)', `
      <div class="field-group">
        <label>Domain</label>
        <input id="imp-domain" class="input-sm code-font" value=".google.com" />
      </div>
      <div class="field-group">
        <label>Raw Cookie Header (name=value; name2=value2)</label>
        <textarea id="imp-raw" class="textarea-lg code-font" placeholder="SID=...; HSID=...; NID=..."></textarea>
      </div>
      <button id="btn-do-import" class="btn-sm primary">Import into Proxy Cookie Jar</button>
    `);
    document.getElementById('btn-do-import').addEventListener('click', async () => {
      const domain = document.getElementById('imp-domain').value.trim();
      const raw = document.getElementById('imp-raw').value.trim();
      const r = await fetch('/api/cookies/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domain, raw }),
      });
      if (r.ok) {
        const d = await r.json();
        closeModal();
        loadCookies();
        showToast(`Imported ${d.imported} cookies for ${domain}`);
      }
    });
  });

  // SSE Realtime Connection
  function connectSse() {
    const es = new EventSource('/api/events');
    es.addEventListener('network:entry', (ev) => {
      const entry = JSON.parse(ev.data);
      state.networkEntries.unshift(entry);
      if (state.networkEntries.length > 300) state.networkEntries.length = 300;
      renderNetworkList();
      if (state.activeTab === 'sources') {
        renderSourceFileOptions(state.networkEntries.filter((e) => !e.isBinary));
        if (entry.type === 'document' && entry.url === state.currentUrl) {
          loadSourceByNetworkId(entry.id);
        }
      }
    });
    es.addEventListener('network:cleared', () => {
      state.networkEntries = [];
      renderNetworkList();
    });
    es.addEventListener('overrides:updated', (ev) => {
      state.overrides = JSON.parse(ev.data);
      renderOverrides();
    });
    es.addEventListener('cookies:updated', (ev) => {
      state.cookies = JSON.parse(ev.data);
      if (state.activeTab === 'storage') renderStoragePanel();
    });
    es.addEventListener('breakpoint:paused', (ev) => {
      const bp = JSON.parse(ev.data);
      openResponseEditorModal({
        mode: 'breakpoint',
        breakpointId: bp.id,
        url: bp.url,
        method: bp.method,
        status: bp.status,
        headers: bp.headers,
        body: bp.body,
      });
    });
  }

  // Initial Bootstrap
  async function init() {
    const [netR, setR] = await Promise.all([
      fetch('/api/network'),
      fetch('/api/settings'),
    ]);
    if (netR.ok) {
      const nd = await netR.json();
      state.networkEntries = nd.entries || [];
      renderNetworkList();
    }
    if (setR.ok) {
      const sd = await setR.json();
      if (sd.settings) {
        uaSelect.value = sd.settings.uaProfile || 'desktop-chrome';
        state.interceptEnabled = Boolean(sd.settings.interceptEnabled);
        updateInterceptButton();
      }
    }
    loadOverrides();
    loadCookies();
    connectSse();
  }

  init();
})();
