'use strict';
const { app, BrowserWindow, Menu, ipcMain } = require('electron');
const path = require('path');
let store; // will be loaded dynamically (ESM)
async function ensureStore() {
  if (store) return store;
  const mod = await import('electron-store');
  const Store = mod.default || mod;
  store = new Store({
    name: 'chat-ms',
    defaults: { autoOpenNow: true, nowFontSize: 15 }
  });
  return store;
}

let win;
let nowWin; // second window

// also forward Now/renderer console to terminal (for debugging)
function wireConsoleForwarding(wc, tag) {
  wc.on('console-message', (_e, level, message) => {
    const levels = ['LOG','WARN','ERROR','INFO','DEBUG'];
    console.log(`[${tag} ${levels[level] ?? level}]`, message);
  });
}

const createNowWindow = () => {
  if (nowWin && !nowWin.isDestroyed()) { nowWin.show(); return; }
  nowWin = new BrowserWindow({
    width: 560,
    height: 380,
    title: 'Chat — Now',
    alwaysOnTop: true,
    autoHideMenuBar: true,
    backgroundColor: '#111111',
    webPreferences: {
      preload: path.join(__dirname, 'now.preload.js'),
      contextIsolation: true,
      nodeIntegration: true,
      sandbox: false
    }
  });
  nowWin.loadFile('now.html');
  nowWin.on('closed', () => { nowWin = null; });
  wireConsoleForwarding(nowWin.webContents, 'now');
};

const toggleNowWindow = () => {
  if (nowWin && !nowWin.isDestroyed()) {
    if (nowWin.isVisible()) nowWin.hide(); else nowWin.show();
  } else {
    createNowWindow();
  }
};

async function createWindow() {
  const storeLocal = await ensureStore();
  win = new BrowserWindow({
    width: 1280,
    height: 850,
    title: 'Chat Max-Smooth Shell',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: false,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true
    }
  });

  wireConsoleForwarding(win.webContents, 'renderer');

  const template = [
    { label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' },
        { type: 'separator' }, { role: 'toggleDevTools' },
        { type: 'separator' },
        { label: 'Auto-open “Now” on startup', type: 'checkbox', checked: !!storeLocal.get('autoOpenNow'), click: (mi) => storeLocal.set('autoOpenNow', !!mi.checked) },
        { type: 'separator' },
        { label: 'Show “Now” Panel', accelerator: 'Ctrl+Shift+N', click: toggleNowWindow }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  win.loadURL(process.env.APP_URL || 'https://chat.openai.com/');
  win.on('closed', () => { win = null; });

  win.webContents.once('did-finish-load', () => {
    try { if (storeLocal.get('autoOpenNow')) createNowWindow(); } catch {}
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });

// keep ipcMain import (even if unused now) for future features

ipcMain.on('cms:stream', (_evt, payload) => {
  if (nowWin && !nowWin.isDestroyed()) {
    nowWin.webContents.send('cms:update', payload);
  }
});

ipcMain.handle('cms:getSetting', async (_e, key) => (await ensureStore()).get(key));
ipcMain.handle('cms:setSetting', async (_e, key, value) => { (await ensureStore()).set(key, value); return true; });

// Now -> main -> chat renderer: send prompt text
ipcMain.on('cms:prompt', (_evt, text) => {
  if (win && !win.isDestroyed()) {
    try { win.show(); win.focus(); } catch {}
    win.webContents.send('cms:prompt', String(text || ''));
  }
});

// Raw stream bridge: chat preload -> main -> Now window
ipcMain.on('cms:raw', (_evt, payload) => {
  if (nowWin && !nowWin.isDestroyed()) {
    nowWin.webContents.send('cms:raw', payload);
  }
});
