'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cmsNow', {
  onUpdate(handler) {
    ipcRenderer.on('cms:update', (_evt, payload) => {
      try { handler(payload); } catch {}
    });
  },
  onRaw(handler) {
    ipcRenderer.on('cms:raw', (_evt, payload) => {
      try { handler(payload); } catch {}
    });
  },
  getSetting(key) {
    return ipcRenderer.invoke('cms:getSetting', key);
  },
  setSetting(key, value) {
    return ipcRenderer.invoke('cms:setSetting', key, value);
  },
  sendPrompt(text) {
    ipcRenderer.send('cms:prompt', String(text || ''));
  }
});
