// Renderer-side timezone spoof for privacy-guard. Runs as a preload script in
// the main frame (isolated world) and injects the overrides into the page's
// main world synchronously, before the page's own scripts run. No Windows
// setting is touched; the selected zone and the main-world function source
// come from the main process over sync IPC.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const GET_CHANNEL = 'privacy-guard:timezone:get';
const UPDATE_CHANNEL = 'privacy-guard:timezone:update';

let mainWorldFn = null;

function makeMainWorldFunction(source) {
  if (typeof source !== 'string' || !source) return null;
  try {
    return (0, eval)('(' + source + '\n)');
  } catch {
    return null;
  }
}

function applyZone(zone) {
  if (typeof mainWorldFn !== 'function') return;
  try {
    contextBridge.executeInMainWorld({
      func: mainWorldFn,
      args: [typeof zone === 'string' && zone ? zone : null],
    });
  } catch { /* executeInMainWorld unavailable */ }
}

try {
  const info = ipcRenderer.sendSync(GET_CHANNEL);
  if (info && typeof info === 'object') {
    mainWorldFn = makeMainWorldFunction(info.source);
    applyZone(info.zone);
  }
} catch { /* main not ready yet */ }

try {
  ipcRenderer.on(UPDATE_CHANNEL, (_event, zone) => applyZone(zone));
} catch { /* ignore */ }
