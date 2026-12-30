'use strict';
// privacy-guard: permanently blocks Claude Desktop's telemetry channels and
// keeps a bounded, in-memory log of traffic sent to Claude/Anthropic hosts.
// Settings live in the plugin host's own settings file (plugin-host.json), so
// the choice survives restarts and updates; defaults block from the first run.
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');
const logic = require('./logic.cjs');
const hooks = require('./hooks.cjs');

const MAX_ENTRIES = 300;
const TIMEZONE_PRELOAD_ID = 'privacy-guard-timezone';
const TIMEZONE_PRELOAD_FILE = path.join(__dirname, 'timezone-preload.cjs');
const TIMEZONE_MAINWORLD_FILE = path.join(__dirname, 'timezone-mainworld.js');
const TZ_GET_CHANNEL = 'privacy-guard:timezone:get';
const TZ_UPDATE_CHANNEL = 'privacy-guard:timezone:update';

function isTrustedTimezoneUrl(url) {
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol === 'https:' && (parsed.hostname === 'claude.ai' || parsed.hostname === 'claude.com')) return true;
    if (parsed.protocol === 'app:' && parsed.hostname === 'localhost') return true;
    if (parsed.protocol === 'claude-ui:' && parsed.hostname === 'bundle') return true;
    return false;
  } catch {
    return false;
  }
}

// The app's install id (userData/ant-did, base64 of a UUID) seeds the fake
// machine GUID and device id, so they stay stable across restarts. In 3p mode
// Claude moves userData to %LOCALAPPDATA%\Claude-3p after plugins load, so the
// default userData has no ant-did yet; check the 3p data dir as a fallback.
function readInstallSeed() {
  const dirs = [];
  try {
    if (electron && electron.app && typeof electron.app.getPath === 'function') {
      dirs.push(electron.app.getPath('userData'));
    }
  } catch { /* optional */ }
  if (process.env.CLAUDE_USER_DATA_DIR) dirs.push(process.env.CLAUDE_USER_DATA_DIR);
  if (process.env.LOCALAPPDATA) dirs.push(path.join(process.env.LOCALAPPDATA, 'Claude-3p'));
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      const raw = fs.readFileSync(path.join(dir, 'ant-did'), 'utf8').trim();
      if (!raw) continue;
      return Buffer.from(raw, 'base64').toString('utf8').trim() || raw;
    } catch { /* try next dir */ }
  }
  return '';
}

module.exports = function (ctx) {
  const log = (...args) => ctx.log(...args);

  const stored = ctx.getSettings();
  let settings = logic.normalizeSettings(stored);
  if (!logic.isInitialized(stored)) {
    try {
      const saved = ctx.setSettings({
        enabled: settings.enabled,
        observe: settings.observe,
        channels: { ...settings.channels },
        timezone: settings.timezone,
      });
      settings = logic.normalizeSettings(saved && typeof saved === 'object' ? saved : settings);
      log('stored permanent defaults: block all telemetry channels');
    } catch (err) {
      log('could not store defaults:', err && err.message ? err.message : err);
    }
  }

  const entries = [];
  let nextId = 1;
  const byChannel = {};
  for (const channel of logic.CHANNELS) byChannel[channel] = { blocked: 0, allowed: 0 };
  const stats = {
    startedAt: Date.now(),
    recorded: 0,
    blocked: 0,
    allowed: 0,
    byChannel,
  };
  const hookStatus = {
    netFetch: false,
    nodeFetch: false,
    netRequest: false,
    netWebSocket: false,
    crashReporter: false,
    nativeProxy: false,
    osInfo: false,
    timezone: false,
    webRequest: false,
    env: false,
    claudeCode: false,
    details: { webRequest: '' },
  };
  const blockLogCounts = new Map();
  const loggedOnce = new Set();

  function decide(url) {
    return logic.decide(url, settings);
  }

  function isBlocked(channel) {
    return settings.enabled === true && settings.channels[channel] === true;
  }

  function record(partial) {
    const entry = {
      id: 0,
      at: Date.now(),
      source: 'fetch',
      method: 'GET',
      url: '',
      host: '',
      path: '',
      channel: null,
      hostKind: 'claude',
      blocked: false,
      status: null,
      bytes: 0,
      responseBytes: 0,
      headers: [],
      bodyPreview: '',
      error: '',
      note: '',
      ...partial,
    };
    if (!settings.observe) {
      entry.id = 0;
      return entry;
    }
    entry.id = nextId++;
    entries.push(entry);
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES);
    stats.recorded++;
    if (entry.blocked) {
      stats.blocked++;
      if (entry.channel && stats.byChannel[entry.channel]) stats.byChannel[entry.channel].blocked++;
      const key = entry.source + ':' + entry.channel;
      const count = (blockLogCounts.get(key) || 0) + 1;
      blockLogCounts.set(key, count);
      if (count <= 3 || count % 100 === 0) {
        log('blocked ' + entry.source + ' ' + entry.method + ' ' + (entry.host || '') + entry.path
          + (entry.channel ? ' [' + entry.channel + ']' : '') + ' (#' + count + ')');
      }
    } else {
      stats.allowed++;
      if (entry.channel && stats.byChannel[entry.channel]) stats.byChannel[entry.channel].allowed++;
    }
    return entry;
  }

  let realTimezone = 'UTC';
  try { realTimezone = new Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { /* optional */ }

  const hookOptions = {
    decide,
    isBlocked,
    record,
    deviceIdentity: hooks.deriveDeviceIdentity(readInstallSeed()),
    timezone: settings.timezone,
    log: (...args) => log(...args),
    logOnce: (key, message) => {
      if (loggedOnce.has(key)) return;
      loggedOnce.add(key);
      log(message);
    },
  };

  let timezoneMainWorldSource = '';
  try {
    timezoneMainWorldSource = fs.readFileSync(TIMEZONE_MAINWORLD_FILE, 'utf8');
  } catch (err) {
    log('timezone main-world script missing:', err && err.message ? err.message : err);
  }
  const timezoneHook = hooks.installTimezoneHook(hookOptions);
  hookStatus.timezone = timezoneHook.installed;

  function timezoneZone() {
    return settings.enabled === true && settings.channels.deviceInfo === true ? settings.timezone : null;
  }

  function rendererTimezone() {
    return timezoneZone() || realTimezone;
  }

  const timezoneSessions = new WeakSet();
  const timezoneWiredContents = new WeakSet();
  const timezoneContentState = new WeakMap();
  let cdpAttachLogged = false;

  function installTimezonePreload(ses) {
    if (!ses || timezoneSessions.has(ses)) return;
    try {
      if (typeof ses.registerPreloadScript === 'function') {
        ses.registerPreloadScript({ type: 'frame', id: TIMEZONE_PRELOAD_ID, filePath: TIMEZONE_PRELOAD_FILE });
      } else if (typeof ses.setPreloads === 'function') {
        const current = typeof ses.getPreloads === 'function' ? ses.getPreloads() : [];
        if (!current.includes(TIMEZONE_PRELOAD_FILE)) ses.setPreloads([...current, TIMEZONE_PRELOAD_FILE]);
      } else {
        return;
      }
      timezoneSessions.add(ses);
    } catch (err) {
      // The id may already be registered on this session; keep it usable.
      timezoneSessions.add(ses);
      hookOptions.logOnce('timezone:preload', 'timezone preload already registered or failed: ' + (err && err.message ? err.message : err));
    }
  }

  function timezoneFrames(wc) {
    try {
      const main = wc.mainFrame;
      return main && Array.isArray(main.framesInSubtree) ? main.framesInSubtree : [];
    } catch {
      return [];
    }
  }

  function injectTimezoneFrame(frame, zone) {
    if (!frame || typeof frame.executeJavaScript !== 'function' || !timezoneMainWorldSource) return;
    try {
      const code = '(' + timezoneMainWorldSource + ')(' + (zone ? JSON.stringify(zone) : 'null') + ');';
      const result = frame.executeJavaScript(code, false);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* frame gone or navigating */ }
  }

  function setTimezoneFrameZone(frame, zone) {
    if (!frame || typeof frame.executeJavaScript !== 'function') return;
    try {
      const code = '(function(){try{var s=globalThis[Symbol.for("privacy-guard.timezone.v1")];'
        + 'if(s&&typeof s.setZone==="function")s.setZone(' + (zone ? JSON.stringify(zone) : 'null') + ');}catch(e){}})();';
      const result = frame.executeJavaScript(code, false);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* frame gone or navigating */ }
  }

  function injectTimezoneIntoContents(wc, zone) {
    for (const frame of timezoneFrames(wc)) injectTimezoneFrame(frame, zone);
  }

  function updateTimezoneInContents(wc, zone) {
    try { wc.send(TZ_UPDATE_CHANNEL, zone); } catch { /* no frame listening */ }
    for (const frame of timezoneFrames(wc)) setTimezoneFrameZone(frame, zone);
    const state = timezoneContentState.get(wc);
    if (state && state.cdp) {
      try {
        const result = wc.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: zone || realTimezone });
        if (result && typeof result.catch === 'function') result.catch(() => {});
      } catch { /* debugger detached */ }
    }
  }

  function maybeAttachTimezoneDebugger(wc) {
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
    let state = timezoneContentState.get(wc);
    if (!state) {
      state = { cdp: false, attaching: false };
      timezoneContentState.set(wc, state);
    }
    if (state.cdp || state.attaching) return;
    let url = '';
    try { url = wc.getURL(); } catch { url = ''; }
    if (!isTrustedTimezoneUrl(url)) return;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.attach !== 'function' || typeof dbg.sendCommand !== 'function') return;
    try {
      if (typeof dbg.isAttached === 'function' && dbg.isAttached()) return;
    } catch { /* attach below reports the error */ }
    state.attaching = true;
    try {
      dbg.attach('1.3');
      state.cdp = true;
      try { dbg.on('detach', () => { state.cdp = false; }); } catch { /* optional */ }
      const zone = timezoneZone();
      const result = dbg.sendCommand('Emulation.setTimezoneOverride', { timezoneId: zone || realTimezone });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (err) {
      if (!cdpAttachLogged) {
        cdpAttachLogged = true;
        log('timezone CDP attach skipped: ' + (err && err.message ? err.message : err));
      }
    } finally {
      state.attaching = false;
    }
  }

  function wireTimezoneContents(wc) {
    if (!wc || timezoneWiredContents.has(wc)) return;
    timezoneWiredContents.add(wc);
    try {
      wc.on('frame-created', (event, details) => {
        const frame = details && details.frame;
        if (frame) injectTimezoneFrame(frame, rendererTimezone());
      });
      wc.on('did-frame-navigate', (event, url, httpResponseCode, httpStatusText, isMainFrame, frameProcessId, frameRoutingId) => {
        let frame = null;
        try {
          if (electron && electron.webFrameMain && typeof electron.webFrameMain.fromId === 'function') {
            frame = electron.webFrameMain.fromId(frameProcessId, frameRoutingId);
          }
        } catch { frame = null; }
        if (frame) injectTimezoneFrame(frame, rendererTimezone());
        else injectTimezoneIntoContents(wc, rendererTimezone());
      });
      wc.on('did-frame-finish-load', (event, isMainFrame) => {
        if (!isMainFrame) injectTimezoneIntoContents(wc, rendererTimezone());
      });
      wc.on('did-finish-load', () => { maybeAttachTimezoneDebugger(wc); });
      wc.on('did-navigate', () => { maybeAttachTimezoneDebugger(wc); });
    } catch { /* optional events */ }
    injectTimezoneIntoContents(wc, rendererTimezone());
    maybeAttachTimezoneDebugger(wc);
  }

  function broadcastTimezone(zone) {
    try {
      const all = electron && electron.webContents && typeof electron.webContents.getAllWebContents === 'function'
        ? electron.webContents.getAllWebContents() : [];
      for (const wc of all) {
        if (wc && !(typeof wc.isDestroyed === 'function' && wc.isDestroyed())) updateTimezoneInContents(wc, zone);
      }
    } catch { /* optional */ }
  }

  function applyTimezone() {
    const zone = timezoneZone();
    hookOptions.timezone = settings.timezone;
    try { timezoneHook.set(zone); } catch { /* optional */ }
    hookStatus.timezone = timezoneHook.installed;
    broadcastTimezone(zone || realTimezone);
  }

  try {
    if (electron && electron.ipcMain && typeof electron.ipcMain.on === 'function') {
      electron.ipcMain.on(TZ_GET_CHANNEL, (event) => {
        let zone = null;
        try { zone = timezoneZone(); } catch { zone = null; }
        event.returnValue = { zone: zone || realTimezone, source: timezoneMainWorldSource };
      });
    }
  } catch { /* optional */ }
  try {
    if (electron && electron.app && typeof electron.app.on === 'function') {
      electron.app.on('session-created', (ses) => { try { installTimezonePreload(ses); } catch { /* optional */ } });
      electron.app.on('web-contents-created', (event, contents) => { try { wireTimezoneContents(contents); } catch { /* optional */ } });
    }
  } catch { /* optional */ }
  applyTimezone();

  const net = electron && electron.net ? electron.net : null;
  try { hookStatus.netFetch = hooks.installFetchHook(net, hookOptions); } catch (err) { log('net.fetch hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.nodeFetch = hooks.installGlobalFetchHook(hookOptions); } catch (err) { log('global fetch hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.netRequest = hooks.installRequestHook(net, hookOptions); } catch (err) { log('net.request hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.netWebSocket = hooks.installWebSocketHook(net, hookOptions); } catch (err) { log('net.WebSocket hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.crashReporter = hooks.installCrashReporterHook(electron ? electron.crashReporter : null, hookOptions); } catch (err) { log('crashReporter hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.nativeProxy = hooks.installNativeProxyHook(hookOptions); } catch (err) { log('native proxy hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.osInfo = hooks.installOsInfoHook(hookOptions); } catch (err) { log('os info hook failed:', err && err.message ? err.message : err); }
  try { hookStatus.claudeCode = hooks.installClaudeCodeHook(hookOptions, electron); } catch (err) { log('claude code hook failed:', err && err.message ? err.message : err); }

  // Child processes (Claude Code and other helpers) inherit these switches.
  // The env guard sets the eventLogging switches in this process's environment
  // and the Claude Code switches in every Claude Code spawn.
  const envGuard = hooks.createEnvGuard(process.env, [...hooks.ENV_KEYS, ...hooks.CLI_ENV_KEYS]);
  function applyEnv() {
    const base = settings.enabled === true && settings.channels.eventLogging === true;
    const cli = settings.enabled === true && settings.channels.claudeCode === true;
    try {
      envGuard.apply([...(base ? hooks.ENV_KEYS : []), ...(cli ? hooks.CLI_ENV_KEYS : [])]);
      hookStatus.env = base;
    } catch (err) {
      hookStatus.env = false;
      log('env guard failed:', err && err.message ? err.message : err);
    }
  }
  applyEnv();

  function applyWebRequest(ses) {
    try {
      const ok = hooks.ensureWebRequestPatched(electron, hookOptions, ses);
      hookStatus.webRequest = ok || hookStatus.webRequest;
      hookStatus.details.webRequest = hookStatus.webRequest ? 'installed' : 'not installed';
      return ok;
    } catch (err) {
      hookStatus.details.webRequest = err && err.message ? err.message : String(err);
      return false;
    }
  }
  applyWebRequest();
  try {
    if (electron && electron.app && typeof electron.app.on === 'function') {
      electron.app.on('session-created', (ses) => { try { applyWebRequest(ses); } catch { /* retried on ready */ } });
    }
  } catch { /* optional */ }

  ctx.onReady(() => {
    if (!hookStatus.nodeFetch) {
      try { hookStatus.nodeFetch = hooks.installGlobalFetchHook(hookOptions); } catch (err) { log('global fetch hook failed (ready):', err && err.message ? err.message : err); }
    }
    if (!hookStatus.netWebSocket) {
      try { hookStatus.netWebSocket = hooks.installWebSocketHook(net, hookOptions); } catch (err) { log('net.WebSocket hook failed (ready):', err && err.message ? err.message : err); }
    }
    if (!hookStatus.nativeProxy) {
      try { hookStatus.nativeProxy = hooks.installNativeProxyHook(hookOptions); } catch (err) { log('native proxy hook failed (ready):', err && err.message ? err.message : err); }
    }
    if (!hookStatus.osInfo) {
      try { hookStatus.osInfo = hooks.installOsInfoHook(hookOptions); } catch (err) { log('os info hook failed (ready):', err && err.message ? err.message : err); }
    }
    if (!hookStatus.claudeCode) {
      try { hookStatus.claudeCode = hooks.installClaudeCodeHook(hookOptions, electron); } catch (err) { log('claude code hook failed (ready):', err && err.message ? err.message : err); }
    }
    const ok = applyWebRequest();
    try {
      if (electron && electron.session && electron.session.defaultSession) installTimezonePreload(electron.session.defaultSession);
    } catch { /* optional */ }
    try {
      const all = electron && electron.webContents && typeof electron.webContents.getAllWebContents === 'function'
        ? electron.webContents.getAllWebContents() : [];
      for (const wc of all) wireTimezoneContents(wc);
    } catch { /* optional */ }
    applyTimezone();
    const enabledChannels = logic.CHANNELS.filter((channel) => settings.channels[channel] === true);
    log('ready: blocking=' + (settings.enabled ? 'on' : 'off')
      + ' channels=' + (enabledChannels.length ? enabledChannels.join(',') : 'none')
      + ' observe=' + (settings.observe ? 'on' : 'off')
      + ' timezone=' + (timezoneZone() || 'off')
      + ' hooks: fetch=' + hookStatus.netFetch + ' nodeFetch=' + hookStatus.nodeFetch + ' request=' + hookStatus.netRequest
      + ' websocket=' + hookStatus.netWebSocket
      + ' webRequest=' + ok + ' crashReporter=' + hookStatus.crashReporter
      + ' nativeProxy=' + hookStatus.nativeProxy + ' osInfo=' + hookStatus.osInfo + ' timezone=' + hookStatus.timezone + ' env=' + hookStatus.env + ' claudeCode=' + hookStatus.claudeCode);
  });

  function viewState() {
    const channelStats = {};
    for (const channel of logic.CHANNELS) {
      channelStats[channel] = { ...stats.byChannel[channel] };
    }
    return {
      settings: {
        enabled: settings.enabled,
        observe: settings.observe,
        channels: { ...settings.channels },
        timezone: settings.timezone,
      },
      timezones: logic.TIMEZONES.slice(),
      timezoneActive: timezoneZone() !== null,
      stats: {
        startedAt: stats.startedAt,
        recorded: stats.recorded,
        blocked: stats.blocked,
        allowed: stats.allowed,
        byChannel: channelStats,
      },
      hooks: { ...hookStatus, details: { ...hookStatus.details } },
      entries: entries.map((entry) => ({
        ...entry,
        headers: Array.isArray(entry.headers) ? entry.headers.map((pair) => [pair[0], pair[1]]) : [],
      })),
      limits: { entries: MAX_ENTRIES, bodyPreview: logic.PREVIEW_LIMIT },
      storage: {
        pluginHome: path.dirname(ctx.dir),
        file: path.join(path.dirname(ctx.dir), 'plugin-host.json'),
      },
      now: Date.now(),
    };
  }

  function save(next) {
    const normalized = logic.normalizeSettings(next);
    const saved = ctx.setSettings({
      enabled: normalized.enabled,
      observe: normalized.observe,
      channels: { ...normalized.channels },
      timezone: normalized.timezone,
    });
    settings = logic.normalizeSettings(saved && typeof saved === 'object' ? saved : normalized);
    applyEnv();
    applyTimezone();
    log('settings saved: blocking=' + (settings.enabled ? 'on' : 'off')
      + ' channels=' + logic.CHANNELS.map((channel) => channel + '=' + (settings.channels[channel] ? 'on' : 'off')).join(',')
      + ' timezone=' + settings.timezone
      + ' observe=' + (settings.observe ? 'on' : 'off'));
    return viewState();
  }

  ctx.rpc.handle('getState', () => viewState());
  ctx.rpc.handle('setEnabled', (value) => save({ ...settings, enabled: value === true }));
  ctx.rpc.handle('setChannel', (channel, value) => {
    if (!logic.CHANNELS.includes(channel)) throw new Error('unknown channel: ' + channel);
    return save({ ...settings, channels: { ...settings.channels, [channel]: value === true } });
  });
  ctx.rpc.handle('setObserve', (value) => save({ ...settings, observe: value === true }));
  ctx.rpc.handle('blockAllNow', () => save({
    enabled: true,
    observe: true,
    channels: logic.defaultChannels(),
    timezone: settings.timezone,
  }));
  ctx.rpc.handle('setTimezone', (zone) => {
    if (!logic.isValidTimezone(zone)) throw new Error('invalid timezone: ' + zone);
    return save({ ...settings, timezone: zone });
  });
  ctx.rpc.handle('clearLog', () => {
    entries.length = 0;
    return viewState();
  });

  log('initialized: netFetch=' + hookStatus.netFetch + ' nodeFetch=' + hookStatus.nodeFetch + ' netRequest=' + hookStatus.netRequest
    + ' netWebSocket=' + hookStatus.netWebSocket + ' crashReporter=' + hookStatus.crashReporter
    + ' nativeProxy=' + hookStatus.nativeProxy + ' osInfo=' + hookStatus.osInfo + ' timezone=' + hookStatus.timezone + ' env=' + hookStatus.env + ' claudeCode=' + hookStatus.claudeCode
    + ' blocking=' + (settings.enabled ? 'on' : 'off') + ' tz=' + (timezoneZone() || 'off'));
};
