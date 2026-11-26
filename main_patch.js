// BEGIN LOCAL SESSIONS PANEL
;
/* Main-process IPC helpers for saving exported Markdown sessions safely. */
;(() => {
  'use strict';
  if (global.__agySessionsPanelMainInstalled) return;
  global.__agySessionsPanelMainInstalled = true;

  const { ipcMain, shell } = require('electron');
  const fs = require('fs');
  const os = require('os');
  const path = require('path');

  function assertOrigin(event) {
    const sf = event?.senderFrame;
    const sender = event?.sender;
    if (
      !sf ||
      sf.parent ||
      (sender?.mainFrame && sf !== sender.mainFrame) ||
      sender?.getType?.() === 'webview' ||
      !/^https:\/\/127\.0\.0\.1:\d+\//.test(sf.url || '')
    ) {
      throw new Error('Unsupported sessions-panel origin');
    }
  }

  function exportsDir() {
    return path.join(os.homedir(), '.gemini', 'antigravity', 'exports');
  }

  function safeSlug(raw) {
    return String(raw || 'session')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'session';
  }

  ipcMain.removeHandler('sessions-panel:save-markdown');
  ipcMain.handle('sessions-panel:save-markdown', async (event, payload) => {
    assertOrigin(event);
    const md = String(payload?.markdown || '');
    if (!md) return { ok: false, error: 'Empty markdown payload' };
    const dir = exportsDir();
    fs.mkdirSync(dir, { recursive: true });
    const slug = safeSlug(payload?.title);
    const shortId = safeSlug(String(payload?.cascadeId || '').slice(0, 8));
    const fileName = shortId ? `${slug}-${shortId}.md` : `${slug}.md`;
    const target = path.join(dir, fileName);
    fs.writeFileSync(target, md, 'utf8');
    const errMsg = await shell.openPath(target);
    return errMsg ? { ok: false, path: target, error: errMsg } : { ok: true, path: target };
  });

  ipcMain.removeHandler('sessions-panel:open-exports');
  ipcMain.handle('sessions-panel:open-exports', async (event) => {
    assertOrigin(event);
    const dir = exportsDir();
    fs.mkdirSync(dir, { recursive: true });
    const errMsg = await shell.openPath(dir);
    return errMsg ? { ok: false, error: errMsg } : { ok: true, path: dir };
  });
})();
// END LOCAL SESSIONS PANEL
