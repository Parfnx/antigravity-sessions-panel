// BEGIN LOCAL SESSIONS PANEL
;
/* Sidebar Sessions Manager button + theme-adaptive popover for Markdown export and cleanup. */
;(() => {
  'use strict';
  if (window.self !== window.top) return;
  if (window.__agySessionsPanelInstalled) return;
  window.__agySessionsPanelInstalled = true;

  const ipc = typeof electron_1 !== 'undefined' ? electron_1.ipcRenderer : null;

  let alive = true;
  let open = false;
  let loading = false;
  let filterText = '';
  let busyId = '';
  let confirmDeleteId = '';
  let statusText = '';
  let statusIsErr = false;
  let sessions = [];

  let csrf = '';
  let host = null;
  let shadow = null;
  let btnHost = null;
  let btnShadow = null;
  let observer = null;
  let mountTimer = 0;
  let syncTimer = 0;

  const clean = (v) => {
    const s = String(v || '').trim();
    return s && s !== '[REDACTED]' ? s : '';
  };

  async function getCsrf(force = false) {
    const find = (s) => clean(String(s || '').match(/"?csrfToken"?\s*:\s*"([^"]+)"/)?.[1]);
    const fromStore = (skip = '') => {
      const out = [];
      try { out.push(clean(localStorage.getItem('agy_session_csrf_token'))); } catch {}
      if (typeof document.cookie === 'string') {
        try {
          const hit = document.cookie.split('; ').find((x) => x.startsWith('csrfToken='));
          if (hit) out.push(clean(hit.slice(10)));
        } catch {}
      }
      return out.find((v) => v && v !== skip) || '';
    };
    const prev = force ? csrf : '';
    if (force) csrf = '';
    if (!csrf && !force) {
      csrf = fromStore() || [...document.scripts].map((s) => find(s.textContent)).find(Boolean) || '';
    }
    if (!csrf) {
      try {
        const r = await fetch('/', { cache: 'no-store' });
        if (r.ok) csrf = find(await r.text());
      } catch {}
    }
    if (!csrf && force) csrf = fromStore(prev);
    return csrf;
  }

  async function lsRpc(method, body = '{}') {
    if (!/^https:\/\/127\.0\.0\.1:\d+$/.test(location.origin)) return null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await getCsrf(attempt > 0);
      if (!token) return null;
      const r = await fetch('/exa.language_server_pb.LanguageServerService/' + method, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-codeium-csrf-token': token,
        },
        body,
      }).catch(() => null);
      if (!r) return null;
      if (r.status === 401 || r.status === 403) {
        csrf = '';
        continue;
      }
      if (!r.ok) {
        const txt = await r.text().catch(() => '');
        throw new Error(txt || `RPC ${method} failed (${r.status})`);
      }
      return r.json().catch(() => ({}));
    }
    return null;
  }

  function parseTs(ts) {
    if (!ts) return 0;
    const ms = Date.parse(ts);
    return Number.isNaN(ms) ? 0 : ms;
  }

  function formatDate(ts) {
    const ms = parseTs(ts);
    if (!ms) return '';
    return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function setStatus(msg, isErr = false) {
    statusText = msg;
    statusIsErr = isErr;
  }

  async function refreshState(showSpinner = false) {
    if (!alive) return;
    if (showSpinner) {
      loading = true;
      render();
    }
    try {
      const res = await lsRpc('GetAllCascadeTrajectories', JSON.stringify({ excludeSubtrajectories: true }));
      if (res) {
        const map = res.trajectorySummaries && typeof res.trajectorySummaries === 'object'
          ? res.trajectorySummaries
          : {};
        const list = Object.entries(map).map(([id, s]) => ({
          id,
          summary: String(s?.summary || '').trim() || `Session ${id.slice(0, 8)}`,
          steps: Number(s?.stepCount || 0),
          status: String(s?.status || '').replace(/^CASCADE_RUN_STATUS_/, '').toLowerCase(),
          updatedMs: parseTs(s?.lastModifiedTime || s?.createdTime),
          updatedLabel: formatDate(s?.lastModifiedTime || s?.createdTime),
        }));
        list.sort((a, b) => b.updatedMs - a.updatedMs);
        sessions = list;
        if (statusIsErr) setStatus('', false);
      }
    } catch (err) {
      setStatus(String(err?.message || err || 'Failed to load sessions'), true);
    } finally {
      loading = false;
      render();
    }
  }

  async function exportMarkdown(sess) {
    if (!sess?.id || busyId) return;
    busyId = sess.id;
    setStatus(`Exporting "${sess.summary.slice(0, 28)}"...`, false);
    render();
    try {
      const trRes = await lsRpc('GetCascadeTrajectory', JSON.stringify({ cascadeId: sess.id }));
      const trajectory = trRes?.trajectory;
      if (!trajectory) throw new Error('Trajectory data not available');
      const mdRes = await lsRpc('ConvertTrajectoryToMarkdown', JSON.stringify({
        trajectory,
        conversationId: sess.id,
      }));
      const markdown = String(mdRes?.markdown || '');
      if (!markdown) throw new Error('Markdown export returned empty output');
      if (ipc && typeof ipc.invoke === 'function') {
        const saved = await ipc.invoke('sessions-panel:save-markdown', {
          title: sess.summary,
          cascadeId: sess.id,
          markdown,
        });
        if (!saved?.ok) throw new Error(saved?.error || 'Failed to save file');
        setStatus(`Saved: ${saved.path}`, false);
      } else {
        await navigator.clipboard.writeText(markdown);
        setStatus('Markdown copied to clipboard', false);
      }
    } catch (err) {
      setStatus(String(err?.message || err || 'Export failed'), true);
    } finally {
      busyId = '';
      render();
    }
  }

  async function deleteSession(sess) {
    if (!sess?.id || busyId) return;
    busyId = sess.id;
    confirmDeleteId = '';
    setStatus('', false);
    render();
    try {
      await lsRpc('DeleteCascadeTrajectory', JSON.stringify({ cascadeId: sess.id }));
      sessions = sessions.filter((x) => x.id !== sess.id);
      setStatus(`Deleted ${sess.id.slice(0, 8)}`, false);
    } catch (err) {
      setStatus(String(err?.message || err || 'Delete failed'), true);
    } finally {
      busyId = '';
      render();
    }
  }

  async function openExportsDir() {
    if (!ipc || typeof ipc.invoke !== 'function') return;
    const res = await ipc.invoke('sessions-panel:open-exports').catch((e) => ({ ok: false, error: String(e) }));
    if (res && !res.ok && res.error) {
      setStatus(res.error, true);
      render();
    }
  }

  function readThemePalette() {
    const shell = document.querySelector('.agy-shell') || document.body;
    const cs = getComputedStyle(shell);
    const bodyCs = getComputedStyle(document.body);
    const pick = (name, fallback) => {
      const v = cs.getPropertyValue(name).trim() || bodyCs.getPropertyValue(name).trim();
      return v || fallback;
    };
    const isLight = document.body.dataset.awMode === 'light';
    return {
      isLight,
      panel: pick('--popover', isLight ? '#f6f7fb' : '#0a081e'),
      card: pick('--card', isLight ? '#ffffff' : '#181436'),
      border: pick('--border', isLight ? '#d0d5e2' : '#3c3570'),
      fg: pick('--foreground', isLight ? '#171923' : '#eeeaff'),
      muted: pick('--muted-foreground', isLight ? '#5a6275' : '#b8b0d8'),
      accent: pick('--primary', isLight ? '#5b46c4' : '#b9a3ff'),
      font: bodyCs.fontFamily || 'system-ui, -apple-system, sans-serif',
    };
  }

  function findSettingsButton() {
    const sidebar =
      document.querySelector('[aria-label="Sidebar"]') ||
      document.querySelector('nav.bg-sidebar') ||
      document.querySelector('.agy-inset-shell > div:first-child');
    const root = sidebar || document;
    const candidates = root.querySelectorAll('button, a, [role="button"]');
    const skipIds = new Set([
      'agy-sessions-panel-btn-host',
      'agy-runtime-panel-btn-host',
      'agy-ctx-panel-btn-host',
      'agy-mcp-panel-btn-host',
      'agy-fast-switch-btn-host',
    ]);
    let best = null;
    for (const el of candidates) {
      if (skipIds.has(el.id) || [...skipIds].some((id) => el.closest('#' + id))) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^Settings$/i.test(txt)) {
        const r = el.getBoundingClientRect();
        if (r.width > 16 && r.height > 16 && r.left < 380 && r.top > window.innerHeight * 0.45) {
          best = el;
        }
      }
    }
    return best;
  }

  function svgEl(paths, size = 15, strokeWidth = 1.65) {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    s.setAttribute('width', String(size));
    s.setAttribute('height', String(size));
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', String(strokeWidth));
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const p = document.createElementNS(ns, d.tag || 'path');
      for (const [k, v] of Object.entries(d)) {
        if (k !== 'tag') p.setAttribute(k, String(v));
      }
      s.appendChild(p);
    }
    return s;
  }

  function iconHistory(size = 15) {
    return svgEl([
      { d: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8' },
      { d: 'M3 3v5h5' },
      { d: 'M12 7v5l4 2' },
    ], size);
  }

  function iconDownload(size = 13) {
    return svgEl([
      { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' },
      { d: 'M7 10l5 5 5-5' },
      { d: 'M12 15V3' },
    ], size);
  }

  function iconTrash(size = 13) {
    return svgEl([
      { d: 'M3 6h18' },
      { d: 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2' },
      { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' },
    ], size);
  }

  function iconRefresh(size = 13) {
    return svgEl([
      { d: 'M21 12a9 9 0 1 1-2.64-6.36' },
      { d: 'M21 3v6h-6' },
    ], size);
  }

  function iconCheck(size = 12) {
    return svgEl([{ d: 'M20 6L9 17l-5-5' }], size, 2);
  }

  function iconX(size = 12) {
    return svgEl([{ d: 'M18 6L6 18' }, { d: 'M6 6l12 12' }], size, 2);
  }

  function iconFolder(size = 13) {
    return svgEl([
      { d: 'M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z' },
    ], size);
  }

  function ensurePopoverHost() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'agy-sessions-panel-host';
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483004;';
    shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        *, *::before, *::after { box-sizing: border-box; }
        .sp-panel {
          position: fixed;
          pointer-events: auto;
          width: 372px;
          max-width: calc(100vw - 20px);
          max-height: min(510px, calc(100vh - 88px));
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 10px;
          border-radius: 10px;
          font-family: var(--sp-font);
          color: var(--sp-fg);
          background: color-mix(in srgb, var(--sp-panel) 92%, transparent);
          backdrop-filter: blur(24px);
          -webkit-backdrop-filter: blur(24px);
          border: 1px solid color-mix(in srgb, var(--sp-border) 55%, transparent);
          box-shadow: 0 14px 40px rgba(0,0,0,0.48), 0 0 0 1px color-mix(in srgb, var(--sp-accent) 14%, transparent);
          transform-origin: bottom left;
        }
        .sp-panel[hidden] { display: none; }
        .sp-panel:not([hidden]) { animation: sp-pop .14s cubic-bezier(.16,1,.3,1); }
        @keyframes sp-pop {
          from { opacity: 0; transform: translateY(6px) scale(.98); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .sp-head {
          display: flex;
          align-items: center;
          gap: 7px;
          padding: 2px 4px 6px;
          border-bottom: 1px solid color-mix(in srgb, var(--sp-border) 35%, transparent);
        }
        .sp-head-title { font-size: 12.5px; font-weight: 600; }
        .sp-count {
          font-size: 10.5px;
          color: var(--sp-muted);
          padding: 1px 6px;
          border-radius: 999px;
          background: color-mix(in srgb, var(--sp-fg) 8%, transparent);
          font-variant-numeric: tabular-nums;
        }
        .sp-spacer { flex: 1; }
        .sp-search {
          width: 100%;
          height: 28px;
          padding: 0 9px;
          border-radius: 7px;
          border: 1px solid color-mix(in srgb, var(--sp-border) 45%, transparent);
          background: color-mix(in srgb, var(--sp-card) 65%, transparent);
          color: var(--sp-fg);
          font: inherit;
          font-size: 11.5px;
          outline: none;
        }
        .sp-search:focus { border-color: color-mix(in srgb, var(--sp-accent) 70%, transparent); }
        .sp-search::placeholder { color: var(--sp-muted); opacity: 0.75; }
        .sp-list {
          display: flex;
          flex-direction: column;
          gap: 5px;
          overflow-y: auto;
          max-height: 320px;
          padding-right: 2px;
          scrollbar-width: thin;
        }
        .sp-card {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 7px 9px;
          border-radius: 8px;
          border: 1px solid color-mix(in srgb, var(--sp-border) 34%, transparent);
          background: color-mix(in srgb, var(--sp-card) 60%, transparent);
          min-width: 0;
        }
        .sp-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .sp-title {
          font-size: 12px;
          font-weight: 500;
          color: var(--sp-fg);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sp-meta {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 10.5px;
          color: var(--sp-muted);
          font-variant-numeric: tabular-nums;
        }
        .sp-actions { display: flex; align-items: center; gap: 2px; flex-shrink: 0; }
        .sp-icon-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 24px;
          height: 24px;
          border: 0;
          border-radius: 6px;
          background: transparent;
          color: var(--sp-muted);
          cursor: pointer;
        }
        .sp-icon-btn:hover { background: color-mix(in srgb, var(--sp-fg) 10%, transparent); color: var(--sp-fg); }
        .sp-icon-btn.danger:hover { background: color-mix(in srgb, #ff5d73 16%, transparent); color: #ff7b8d; }
        .sp-icon-btn:disabled { opacity: 0.45; cursor: wait; }
        .sp-empty { padding: 18px 10px; text-align: center; font-size: 11.5px; color: var(--sp-muted); }
        .sp-foot {
          display: flex;
          gap: 6px;
          padding-top: 4px;
          border-top: 1px solid color-mix(in srgb, var(--sp-border) 35%, transparent);
        }
        .sp-btn {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          height: 29px;
          padding: 0 10px;
          border-radius: 7px;
          font: inherit;
          font-size: 11.5px;
          font-weight: 500;
          cursor: pointer;
        }
        .sp-btn-primary {
          flex: 1;
          color: var(--sp-fg);
          background: color-mix(in srgb, var(--sp-accent) 16%, var(--sp-card));
          border: 1px solid color-mix(in srgb, var(--sp-accent) 42%, transparent);
        }
        .sp-btn-primary:hover { background: color-mix(in srgb, var(--sp-accent) 24%, var(--sp-card)); }
        .sp-btn-ghost {
          color: var(--sp-muted);
          background: transparent;
          border: 1px solid color-mix(in srgb, var(--sp-border) 40%, transparent);
        }
        .sp-btn-ghost:hover { color: var(--sp-fg); background: color-mix(in srgb, var(--sp-fg) 8%, transparent); }
        .sp-status {
          font-size: 10.5px;
          color: var(--sp-muted);
          padding: 2px 4px 0;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .sp-status.err { color: #ff8596; }
      </style>
      <div class="sp-panel" hidden role="dialog" aria-label="Sessions & Markdown Export">
        <div class="sp-head"></div>
        <input class="sp-search" type="search" placeholder="Filter conversations..." />
        <div class="sp-list"></div>
        <div class="sp-foot"></div>
        <div class="sp-status" hidden></div>
      </div>
    `;
    shadow.querySelector('.sp-search').addEventListener('input', (e) => {
      filterText = String(e.target.value || '');
      renderList();
    });
    document.body.appendChild(host);
  }

  function applyPaletteVars() {
    const p = readThemePalette();
    const apply = (el) => {
      if (!el) return;
      el.style.setProperty('--sp-panel', p.panel);
      el.style.setProperty('--sp-card', p.card);
      el.style.setProperty('--sp-border', p.border);
      el.style.setProperty('--sp-fg', p.fg);
      el.style.setProperty('--sp-muted', p.muted);
      el.style.setProperty('--sp-accent', p.accent);
      el.style.setProperty('--sp-font', p.font);
    };
    apply(host);
    apply(btnHost);
  }

  function positionPanel() {
    if (!shadow || !open) return;
    const panel = shadow.querySelector('.sp-panel');
    if (!panel || !btnHost) return;
    const r = btnHost.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 382));
    const bottom = Math.max(12, window.innerHeight - r.top + 8);
    panel.style.left = Math.round(left) + 'px';
    panel.style.bottom = Math.round(bottom) + 'px';
  }

  function togglePanel(next) {
    open = typeof next === 'boolean' ? next : !open;
    confirmDeleteId = '';
    if (open) {
      ensurePopoverHost();
      applyPaletteVars();
      render();
      positionPanel();
      void refreshState(true);
    } else {
      render();
    }
  }

  function renderButton() {
    if (!btnShadow) return;
    const btn = btnShadow.querySelector('.sp-nav-btn');
    if (!btn) return;
    btn.setAttribute('aria-expanded', String(open));
    btn.toggleAttribute('data-open', open);
    const narrow = btnHost && btnHost.getBoundingClientRect().width < 96;
    const label = btnShadow.querySelector('.sp-nav-label');
    const pill = btnShadow.querySelector('.sp-nav-pill');
    if (label) label.hidden = Boolean(narrow);
    if (pill) {
      pill.textContent = String(sessions.length);
      pill.hidden = Boolean(narrow);
      pill.title = `${sessions.length} saved conversations`;
    }
  }

  function renderList() {
    if (!shadow) return;
    const list = shadow.querySelector('.sp-list');
    if (!list) return;
    const q = filterText.trim().toLowerCase();
    const items = q
      ? sessions.filter((s) => s.summary.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))
      : sessions;

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'sp-empty';
      empty.textContent = loading ? 'Loading conversations...' : q ? `No sessions matching "${filterText}".` : 'No saved sessions.';
      list.replaceChildren(empty);
      return;
    }

    const cards = [];
    for (const sess of items.slice(0, 80)) {
      const card = document.createElement('div');
      card.className = 'sp-card';

      const info = document.createElement('div');
      info.className = 'sp-info';
      const title = document.createElement('div');
      title.className = 'sp-title';
      title.textContent = sess.summary;
      title.title = `${sess.summary} (${sess.id})`;

      const meta = document.createElement('div');
      meta.className = 'sp-meta';
      const parts = [`${sess.steps} steps`];
      if (sess.updatedLabel) parts.push(sess.updatedLabel);
      if (sess.status && sess.status !== 'unspecified' && sess.status !== 'idle') parts.push(sess.status);
      meta.textContent = parts.join(' · ');
      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'sp-actions';

      const expBtn = document.createElement('button');
      expBtn.type = 'button';
      expBtn.className = 'sp-icon-btn';
      expBtn.title = 'Export conversation to Markdown';
      expBtn.disabled = busyId === sess.id;
      expBtn.appendChild(iconDownload(13));
      expBtn.onclick = () => void exportMarkdown(sess);
      actions.appendChild(expBtn);

      if (confirmDeleteId === sess.id) {
        const okBtn = document.createElement('button');
        okBtn.type = 'button';
        okBtn.className = 'sp-icon-btn danger';
        okBtn.title = 'Confirm delete session';
        okBtn.appendChild(iconCheck(12));
        okBtn.onclick = () => void deleteSession(sess);

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'sp-icon-btn';
        cancelBtn.title = 'Cancel';
        cancelBtn.appendChild(iconX(12));
        cancelBtn.onclick = () => {
          confirmDeleteId = '';
          renderList();
        };
        actions.append(okBtn, cancelBtn);
      } else {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'sp-icon-btn danger';
        delBtn.title = 'Delete session';
        delBtn.disabled = busyId === sess.id;
        delBtn.appendChild(iconTrash(13));
        delBtn.onclick = () => {
          confirmDeleteId = sess.id;
          renderList();
        };
        actions.appendChild(delBtn);
      }

      card.append(info, actions);
      cards.push(card);
    }
    list.replaceChildren(...cards);
  }

  function render() {
    applyPaletteVars();
    renderButton();
    if (!shadow) return;
    const panel = shadow.querySelector('.sp-panel');
    if (!panel) return;
    panel.hidden = !open;
    if (!open) return;

    const head = shadow.querySelector('.sp-head');
    const title = document.createElement('span');
    title.className = 'sp-head-title';
    title.textContent = 'Sessions & Export';
    const count = document.createElement('span');
    count.className = 'sp-count';
    count.textContent = String(sessions.length);
    const spacer = document.createElement('span');
    spacer.className = 'sp-spacer';
    const refBtn = document.createElement('button');
    refBtn.type = 'button';
    refBtn.className = 'sp-icon-btn';
    refBtn.title = 'Refresh';
    refBtn.appendChild(iconRefresh(13));
    refBtn.onclick = () => void refreshState(true);
    head.replaceChildren(iconHistory(14), title, count, spacer, refBtn);

    renderList();

    const foot = shadow.querySelector('.sp-foot');
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'sp-btn sp-btn-primary';
    reloadBtn.append(iconRefresh(13), document.createTextNode(loading ? 'Loading...' : 'Refresh'));
    reloadBtn.onclick = () => void refreshState(true);

    const footNodes = [reloadBtn];
    if (ipc && typeof ipc.invoke === 'function') {
      const expDirBtn = document.createElement('button');
      expDirBtn.type = 'button';
      expDirBtn.className = 'sp-btn sp-btn-ghost';
      expDirBtn.title = 'Open ~/.gemini/antigravity/exports';
      expDirBtn.append(iconFolder(13), document.createTextNode('Exports'));
      expDirBtn.onclick = () => void openExportsDir();
      footNodes.push(expDirBtn);
    }
    foot.replaceChildren(...footNodes);

    const stEl = shadow.querySelector('.sp-status');
    stEl.hidden = !statusText;
    stEl.className = 'sp-status' + (statusIsErr ? ' err' : '');
    stEl.textContent = statusText;
    stEl.title = statusText;

    positionPanel();
  }

  function mountButton() {
    if (!alive) return;
    const settingsEl = findSettingsButton();
    if (!settingsEl) return;
    const scs = getComputedStyle(settingsEl);
    if (!btnHost) {
      btnHost = document.createElement('div');
      btnHost.id = 'agy-sessions-panel-btn-host';
      btnHost.style.cssText = 'display:block;width:100%;margin-bottom:2px;';
      btnShadow = btnHost.attachShadow({ mode: 'open' });
      btnShadow.innerHTML = `
        <style>
          :host { all: initial; display: block; width: 100%; }
          *, *::before, *::after { box-sizing: border-box; }
          .sp-nav-btn {
            display: flex;
            align-items: center;
            width: 100%;
            border: 0;
            background: transparent;
            color: var(--sp-muted);
            font-family: var(--sp-font);
            font-size: var(--sp-btn-size, 13px);
            font-weight: var(--sp-btn-weight, 500);
            line-height: 1.3;
            padding: var(--sp-btn-pad, 6px 10px);
            min-height: var(--sp-btn-h, 30px);
            border-radius: var(--sp-btn-rad, 6px);
            gap: 8px;
            cursor: pointer;
            text-align: left;
            transition: background .12s ease, color .12s ease;
            overflow: hidden;
          }
          .sp-nav-btn:hover, .sp-nav-btn[data-open="true"] {
            background: color-mix(in srgb, var(--sp-fg) 8%, transparent);
            color: var(--sp-fg);
          }
          .sp-nav-ico { display: inline-flex; align-items: center; flex-shrink: 0; }
          .sp-nav-ico svg { opacity: 0.9; }
          .sp-nav-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
          .sp-nav-pill {
            margin-left: auto;
            font-size: 10.5px;
            color: var(--sp-muted);
            opacity: 0.8;
            font-variant-numeric: tabular-nums;
          }
        </style>
        <button class="sp-nav-btn" type="button" aria-expanded="false">
          <span class="sp-nav-ico"></span>
          <span class="sp-nav-label">Sessions</span>
          <span class="sp-nav-pill">0</span>
        </button>
      `;
      btnShadow.querySelector('.sp-nav-ico').appendChild(iconHistory(15));
      btnShadow.querySelector('.sp-nav-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        togglePanel();
      });
    }

    btnHost.style.setProperty('--sp-btn-size', scs.fontSize || '13px');
    btnHost.style.setProperty('--sp-btn-weight', scs.fontWeight || '500');
    btnHost.style.setProperty('--sp-btn-pad', scs.padding || '6px 10px');
    btnHost.style.setProperty('--sp-btn-h', scs.height && parseFloat(scs.height) >= 24 ? scs.height : '30px');
    btnHost.style.setProperty('--sp-btn-rad', scs.borderRadius || '6px');

    const parent = settingsEl.parentElement;
    if (!parent) return;
    let anchor = settingsEl;
    const pcs = getComputedStyle(parent);
    if (pcs.display.includes('flex') && pcs.flexDirection === 'row' && parent.parentElement) {
      anchor = parent;
    }
    const container = anchor.parentElement;
    if (!container) return;

    const stackOrder = [
      document.getElementById('agy-runtime-panel-btn-host'),
      document.getElementById('agy-ctx-panel-btn-host'),
      document.getElementById('agy-mcp-panel-btn-host'),
      document.getElementById('agy-fast-switch-btn-host'),
      anchor,
    ];
    const targetBefore = stackOrder.find((el) => el && el.parentElement === container) || anchor;
    if (btnHost.parentElement !== container || btnHost.nextSibling !== targetBefore) {
      container.insertBefore(btnHost, targetBefore);
    }

    applyPaletteVars();
    renderButton();
  }

  function start() {
    ensurePopoverHost();
    mountButton();
    void refreshState(false);
    observer = new MutationObserver(() => {
      if (!mountTimer) {
        mountTimer = setTimeout(() => {
          mountTimer = 0;
          mountButton();
          applyPaletteVars();
        }, 160);
      }
    });
    observer.observe(document.getElementById('root') || document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-aw-theme', 'data-aw-mode'],
    });
    syncTimer = setInterval(() => void refreshState(false), 30000);
    window.addEventListener('resize', () => {
      positionPanel();
      renderButton();
    });
    document.addEventListener('pointerdown', (e) => {
      if (!open) return;
      const path = e.composedPath();
      if (path.includes(host) || path.includes(btnHost)) return;
      togglePanel(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        togglePanel(false);
      }
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
// END LOCAL SESSIONS PANEL
