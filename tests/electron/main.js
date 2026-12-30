'use strict';
// Integration check for the privacy-guard plugin inside a real Electron main
// process (Electron 41 from the local cache). Run:
//   electron tests/electron
// Writes tests/electron/report.json and exits 0 / 1.
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const util = require('node:util');
const electron = require('electron');
const { app, net, session, crashReporter, BrowserWindow } = electron;
const hooks = require('../../hooks.cjs');
// Start from a clean environment even when the test is launched from a
// Claude Desktop session that already exports the telemetry switches.
for (const key of [...hooks.ENV_KEYS, ...hooks.CLI_ENV_KEYS]) delete process.env[key];

const reportFile = path.join(__dirname, 'report.json');
app.setPath('userData', path.join(__dirname, 'userdata'));
app.commandLine.appendSwitch('disable-gpu');
// Keep running after the throwaway WebSocket test window closes.
app.on('window-all-closed', () => {});

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: !!condition, detail: detail === undefined ? '' : String(detail) });
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

function finish(code) {
  try {
    fs.writeFileSync(reportFile, JSON.stringify({ code, electron: process.versions.electron, results }, null, 2));
  } catch { /* nothing else to do */ }
  app.exit(code);
}

process.on('uncaughtException', (err) => {
  check('uncaughtException', false, err && err.stack ? err.stack : String(err));
  finish(1);
});
process.on('unhandledRejection', (err) => {
  check('unhandledRejection', false, err && err.stack ? err.stack : String(err));
  finish(1);
});

const plugin = require('../../main.cjs');
const osModule = require('node:os');
const realTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const realOffset = new Date().getTimezoneOffset();
const originalOsHostname = osModule.hostname;
const originalOsCpus = osModule.cpus;
const originalOsHostnameText = Function.prototype.toString.call(originalOsHostname);
const originalOsCpusText = Function.prototype.toString.call(originalOsCpus);
const testSeed = '11111111-2222-4333-8444-555555555555';
try {
  fs.mkdirSync(path.join(__dirname, 'userdata'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'userdata', 'ant-did'), Buffer.from(testSeed).toString('base64'));
} catch { /* seed is optional */ }
let stored = {};
const rpc = new Map();
const logs = [];
let readyFn = null;
const ctx = {
  id: 'privacy-guard',
  dir: path.join(__dirname, 'plugins', 'privacy-guard'),
  log: (...args) => logs.push(args.join(' ')),
  getSettings: () => structuredClone(stored),
  setSettings: (patch) => { stored = { ...stored, ...structuredClone(patch) }; return structuredClone(stored); },
  rpc: { handle: (method, fn) => rpc.set(method, fn) },
  onReady: (fn) => { readyFn = fn; },
};
plugin(ctx);

app.whenReady().then(async () => {
  try {
    if (readyFn) readyFn();
    const state = () => rpc.get('getState')();
    let current = state();

    check('defaults stored permanently',
      stored.enabled === true && stored.observe === true && stored.timezone === 'UTC'
        && stored.channels && ['eventLogging', 'rum', 'crash', 'updater', 'favicons', 'dictation', 'otlp', 'systemProxy', 'analytics', 'deviceInfo', 'claudeCode']
          .every((channel) => stored.channels[channel] === true),
      JSON.stringify(stored));
    check('hooks netFetch', current.hooks.netFetch === true);
    check('hooks nodeFetch', current.hooks.nodeFetch === true);
    check('hooks netRequest', current.hooks.netRequest === true);
    check('hooks webRequest', current.hooks.webRequest === true, JSON.stringify(current.hooks.details));
    check('hooks crashReporter', current.hooks.crashReporter === true);
    check('hooks nativeProxy', current.hooks.nativeProxy === true);
    check('hooks osInfo', current.hooks.osInfo === true);
    check('hooks timezone', current.hooks.timezone === true);
    check('hooks env', current.hooks.env === true);
    check('hooks claudeCode', current.hooks.claudeCode === true, JSON.stringify(current.hooks));
    check('timezone defaults exposed',
      current.settings.timezone === 'UTC' && current.timezoneActive === true
        && Array.isArray(current.timezones) && current.timezones.includes('Asia/Tokyo') && current.timezones.includes('UTC'),
      JSON.stringify({ timezone: current.settings.timezone, active: current.timezoneActive, count: current.timezones && current.timezones.length }));
    check('main process timezone spoofed to UTC by default',
      process.env.TZ === 'UTC' && Intl.DateTimeFormat().resolvedOptions().timeZone === 'UTC'
        && Intl.DateTimeFormat('en-US').resolvedOptions().timeZone === 'UTC' && new Date().getTimezoneOffset() === 0,
      JSON.stringify({ envTZ: process.env.TZ, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset() }));

    // Time zone spoofing: main process, renderer main frame, subframe, live switch and restore.
    let tzState = rpc.get('setTimezone')('Asia/Tokyo');
    check('setTimezone switches main process live',
      stored.timezone === 'Asia/Tokyo' && tzState.settings.timezone === 'Asia/Tokyo'
        && process.env.TZ === 'Asia/Tokyo'
        && Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Tokyo'
        && Intl.DateTimeFormat('en-US').resolvedOptions().timeZone === 'Asia/Tokyo'
        && new Date().getTimezoneOffset() === -540
        && new Date().toString().includes('GMT+0900'),
      JSON.stringify({ stored: stored.timezone, envTZ: process.env.TZ, tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset(), str: new Date().toString() }));
    let invalidTzError = '';
    try { rpc.get('setTimezone')('Not/AZone'); } catch (err) { invalidTzError = err && err.message ? err.message : String(err); }
    check('setTimezone rejects invalid zone', invalidTzError !== '' && stored.timezone === 'Asia/Tokyo', invalidTzError);
    {
      const tzDir = fs.mkdtempSync(path.join(osModule.tmpdir(), 'pg-tz-'));
      try {
        fs.writeFileSync(path.join(tzDir, 'frame.html'), '<!doctype html><meta charset="utf-8"><script>'
          + 'window.__frameTz = { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset(), str: new Date().toString(), localNoon: new Date(2026, 0, 15, 12, 0, 0).toISOString(), hasState: !!globalThis[Symbol.for("privacy-guard.timezone.v1")] };'
          + '</script>');
        fs.writeFileSync(path.join(tzDir, 'page.html'), '<!doctype html><meta charset="utf-8"><iframe src="frame.html"></iframe><script>'
          + 'window.__pageTz = { tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset(), str: new Date().toString(), localNoon: new Date(2026, 0, 15, 12, 0, 0).toISOString(), parsed: new Date(Date.parse("2026-01-15T12:00:00")).toISOString(), hasState: !!globalThis[Symbol.for("privacy-guard.timezone.v1")] };'
          + '</script>');
        const tzWin = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
        try {
          await tzWin.loadFile(path.join(tzDir, 'page.html'));
          await new Promise((resolve) => setTimeout(resolve, 300));
          const tzMain = JSON.parse(await tzWin.webContents.executeJavaScript('JSON.stringify(window.__pageTz)'));
          check('renderer main frame sees spoofed timezone before page scripts',
            tzMain.tz === 'Asia/Tokyo' && tzMain.off === -540 && tzMain.str.includes('GMT+0900')
              && tzMain.localNoon === '2026-01-15T03:00:00.000Z' && tzMain.parsed === '2026-01-15T03:00:00.000Z' && tzMain.hasState === true,
            JSON.stringify(tzMain));
          const subframes = tzWin.webContents.mainFrame.framesInSubtree.filter((frame) => frame !== tzWin.webContents.mainFrame);
          let tzFrame = null;
          for (const frame of subframes) {
            try {
              const value = JSON.parse(await frame.executeJavaScript('JSON.stringify(window.__frameTz)'));
              if (value && value.tz) { tzFrame = value; break; }
            } catch { /* next frame */ }
          }
          check('renderer subframe sees spoofed timezone before page scripts',
            !!tzFrame && tzFrame.tz === 'Asia/Tokyo' && tzFrame.off === -540 && tzFrame.str.includes('GMT+0900')
              && tzFrame.localNoon === '2026-01-15T03:00:00.000Z' && tzFrame.hasState === true,
            JSON.stringify(tzFrame));

          rpc.get('setTimezone')('America/New_York');
          await new Promise((resolve) => setTimeout(resolve, 300));
          const liveProbe = 'JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset(), str: new Date().toString(), localNoon: new Date(2026, 0, 15, 12, 0, 0).toISOString(), localString: new Date(2026, 0, 15, 12, 0, 0).toLocaleString("en-US"), hours: new Date(2026, 0, 15, 12, 0, 0).getHours() })';
          const tzMain2 = JSON.parse(await tzWin.webContents.executeJavaScript(liveProbe));
          check('renderer live timezone switch updates main frame',
            tzMain2.tz === 'America/New_York' && tzMain2.off === 300 && tzMain2.str.includes('GMT-0500')
              && tzMain2.localNoon === '2026-01-15T17:00:00.000Z' && tzMain2.hours === 12 && tzMain2.localString.includes('12:00:00'),
            JSON.stringify(tzMain2));
          let tzFrame2 = null;
          for (const frame of subframes) {
            try {
              const value = JSON.parse(await frame.executeJavaScript(liveProbe));
              if (value && value.tz) { tzFrame2 = value; break; }
            } catch { /* next frame */ }
          }
          check('renderer live timezone switch updates subframe',
            !!tzFrame2 && tzFrame2.tz === 'America/New_York' && tzFrame2.off === 300 && tzFrame2.localNoon === '2026-01-15T17:00:00.000Z',
            JSON.stringify(tzFrame2));

          rpc.get('setChannel')('deviceInfo', false);
          await new Promise((resolve) => setTimeout(resolve, 300));
          const realMainTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
          const realMainOff = new Date().getTimezoneOffset();
          const tzOffPage = JSON.parse(await tzWin.webContents.executeJavaScript('JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset(), str: new Date().toString() })'));
          check('deviceInfo off restores real timezone in main process and renderer',
            realMainTz === realTimezone && realMainOff === realOffset
              && process.env.TZ === realTimezone
              && tzOffPage.tz === realTimezone && tzOffPage.off === realOffset,
            JSON.stringify({ realTimezone, realOffset, realMainTz, realMainOff, envTZ: process.env.TZ, page: tzOffPage }));

          rpc.get('setChannel')('deviceInfo', true);
          await new Promise((resolve) => setTimeout(resolve, 300));
          const tzOnPage = JSON.parse(await tzWin.webContents.executeJavaScript('JSON.stringify({ tz: Intl.DateTimeFormat().resolvedOptions().timeZone, off: new Date().getTimezoneOffset() })'));
          check('deviceInfo on reapplies selected timezone in renderer',
            tzOnPage.tz === 'America/New_York' && tzOnPage.off === 300 && process.env.TZ === 'America/New_York'
              && Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/New_York',
            JSON.stringify({ page: tzOnPage, envTZ: process.env.TZ, mainTz: Intl.DateTimeFormat().resolvedOptions().timeZone }));
        } finally {
          tzWin.destroy();
        }
      } finally {
        try { fs.rmSync(tzDir, { recursive: true, force: true }); } catch { /* optional */ }
      }
    }

    // node:os spoof: CPU model and hostname are answered with generic values.
    check('os.hostname spoofed', osModule.hostname() === 'DESKTOP-8H2K4Q1', osModule.hostname());
    const osCpus = osModule.cpus();
    check('os.cpus model spoofed',
      Array.isArray(osCpus) && osCpus.length > 0 && osCpus.every((cpu) => cpu.model === 'Generic x64 Processor'),
      JSON.stringify(osCpus[0] && { model: osCpus[0].model, speed: osCpus[0].speed }));
    check('os wrappers keep introspection parity',
      osModule.hostname !== originalOsHostname && osModule.cpus !== originalOsCpus
        && osModule.hostname.name === originalOsHostname.name
        && osModule.cpus.name === originalOsCpus.name
        && Function.prototype.toString.call(osModule.hostname) === originalOsHostnameText
        && Function.prototype.toString.call(osModule.cpus) === originalOsCpusText
        && String(osModule.cpus) === originalOsCpusText
        && util.types.isProxy(osModule.hostname) === false
        && util.types.isProxy(osModule.cpus) === false,
      JSON.stringify({
        hostSource: Function.prototype.toString.call(osModule.hostname).slice(0, 80),
        cpusSource: Function.prototype.toString.call(osModule.cpus).slice(0, 80),
        isProxy: [util.types.isProxy(osModule.hostname), util.types.isProxy(osModule.cpus)],
      }));
    await tick();
    current = state();
    const osEntries = current.entries.filter((item) => item.source === 'native' && item.channel === 'deviceInfo');
    check('os spoof entries recorded',
      osEntries.some((item) => item.url === 'native://node-os/hostname' && item.blocked === true)
        && osEntries.some((item) => item.url === 'native://node-os/cpus' && item.blocked === true),
      JSON.stringify(osEntries.map((item) => item.url)));

    // electron.net.fetch: Event Logging is answered locally.
    const fetchResponse = await net.fetch('https://claude.ai/api/event_logging/v2/batch', {
      method: 'POST',
      headers: { authorization: 'Bearer xyz', 'content-type': 'application/json' },
      body: '{"events":[{"event_name":"test"}]}',
    });
    const fetchText = await fetchResponse.text();
    await tick();
    current = state();
    let entry = current.entries.find((item) => item.source === 'fetch' && item.channel === 'eventLogging');
    check('net.fetch blocked with 200 {}', fetchResponse.status === 200 && fetchText === '{}', fetchResponse.status + ' ' + fetchText);
    check('net.fetch entry recorded with body', !!entry && entry.blocked === true && entry.bodyPreview.includes('test'), entry && entry.bodyPreview);
    check('net.fetch headers masked', !!entry && entry.headers.some((pair) => pair[0] === 'authorization' && pair[1] === 'Bearer •••'), entry && JSON.stringify(entry.headers));

    const rumResponse = await net.fetch('https://claude.ai/api/v2/rum', { method: 'POST', body: 'x' });
    check('net.fetch RUM answered 202', rumResponse.status === 202, rumResponse.status);

    // Extended channels: updater, Google favicons, OTLP export, dictation ticket.
    const updaterResponse = await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=test-device&version=20.3155.2', { cache: 'no-store' });
    const updaterText = await updaterResponse.text();
    check('net.fetch updater blocked with 200 {}', updaterResponse.status === 200 && updaterText === '{}', updaterResponse.status + ' ' + updaterText);
    const faviconResponse = await net.fetch('https://www.google.com/s2/favicons?domain=example.com');
    check('net.fetch google favicon blocked', faviconResponse.status === 200, faviconResponse.status);
    const gstaticResponse = await net.fetch('https://t0.gstatic.com/faviconV2?client=SOCIAL&url=https://example.com');
    check('net.fetch gstatic favicon blocked', gstaticResponse.status === 200, gstaticResponse.status);
    const otlpResponse = await net.fetch('https://claude.ai/v1/desktop/otlp/v1/logs', { method: 'POST', body: '{"resourceLogs":[]}' });
    check('net.fetch OTLP export blocked', otlpResponse.status === 200, otlpResponse.status);
    const ticketResponse = await net.fetch('https://claude.ai/v1/desktop/dictation/ticket', { method: 'POST', body: '{}' });
    check('net.fetch dictation ticket blocked', ticketResponse.status === 200, ticketResponse.status);
    const mojitoResponse = await net.fetch('https://claude.ai/api/mojito/v1', { method: 'POST', body: '{"event":"x"}' });
    const mojitoText = await mojitoResponse.text();
    check('net.fetch web analytics mojito blocked', mojitoResponse.status === 200 && mojitoText === '{}', mojitoResponse.status + ' ' + mojitoText);
    const reportMetricsResponse = await net.fetch('https://api.anthropic.com/claudeai-rpc/anthropic.claudeai_edge.v1.ClientMetricsService/ReportMetrics', { method: 'POST', body: '{"top_site_loads":[]}' });
    check('net.fetch ClientMetricsService ReportMetrics blocked', reportMetricsResponse.status === 200, reportMetricsResponse.status);
    const collectorResponse = await net.fetch('https://collector.invalid/v1/logs', { method: 'POST', body: '{}' });
    check('net.fetch custom OTLP collector blocked', collectorResponse.status === 200, collectorResponse.status);
    await tick();
    current = state();
    const channelsSeen = current.entries.filter((item) => item.source === 'fetch').map((item) => item.channel);
    check('extended fetch channels recorded', ['updater', 'favicons', 'favicons', 'otlp', 'dictation', 'analytics', 'analytics', 'otlp']
      .every((channel) => channelsSeen.includes(channel)), JSON.stringify(channelsSeen));

    // Node's global fetch (undici) in the main process goes through the same rules.
    const globalFetchResponse = await fetch('https://claude.ai/api/organizations/org-1/experiences/track', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"experience_uuid":"x"}',
    });
    const globalFetchText = await globalFetchResponse.text();
    await tick();
    current = state();
    const globalFetchEntry = current.entries.find((item) => item.source === 'nodeFetch');
    check('global fetch analytics blocked', globalFetchResponse.status === 200 && globalFetchText === '{}'
      && !!globalFetchEntry && globalFetchEntry.blocked === true && globalFetchEntry.channel === 'analytics',
      globalFetchResponse.status + ' ' + JSON.stringify(globalFetchEntry && { channel: globalFetchEntry.channel, blocked: globalFetchEntry.blocked, url: globalFetchEntry.url }));
    const otlpEntry = current.entries.find((item) => item.channel === 'otlp');
    check('OTLP entry has body preview', !!otlpEntry && otlpEntry.blocked === true && otlpEntry.bodyPreview === '{"resourceLogs":[]}', otlpEntry && otlpEntry.bodyPreview);

    // Renderer WebSocket on the dictation path: the webRequest hook must cancel
    // the handshake before it reaches the server. (electron.net.WebSocket does
    // not exist in Electron 41; Claude's Electron 45 uses it and is covered by
    // hooks.installWebSocketHook, tested with a fake in the unit tests.)
    {
      let wsConnections = 0;
      const http = require('node:http');
      const server = http.createServer((req, res) => {
        const port = req.socket.localPort;
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><meta charset="utf-8"><script>'
          + 'window.__ws = "pending";'
          + 'try { const s = new WebSocket("ws://127.0.0.1:' + port + '/api/ws/speech_to_text/voice_stream?use_case=sable_otter");'
          + ' s.onopen = () => { window.__ws = "open"; };'
          + ' s.onerror = () => { window.__ws = "error"; };'
          + ' s.onclose = (e) => { window.__ws = "close:" + e.code; };'
          + '} catch (e) { window.__ws = "throw:" + e.message; }'
          + '</script>');
      });
      server.on('upgrade', (req, socket) => { wsConnections++; socket.destroy(); });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = server.address().port;
      const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true } });
      await win.loadURL('http://127.0.0.1:' + port + '/');
      let wsResult = 'pending';
      for (let i = 0; i < 30; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        try { wsResult = await win.webContents.executeJavaScript('window.__ws'); } catch { /* retry */ }
        if (wsResult && wsResult !== 'pending') break;
      }
      win.destroy();
      server.close();
      current = state();
      entry = current.entries.find((item) => item.source === 'webRequest' && item.channel === 'dictation');
      check('renderer WebSocket dictation blocked by webRequest',
        !!wsResult && wsResult !== 'open' && wsConnections === 0 && !!entry && entry.blocked === true,
        JSON.stringify({ wsResult, wsConnections, entry: entry && { blocked: entry.blocked, url: entry.url, note: entry.note } }));
    }

    // electron.net.request: shape used by Claude's main-process EventLogging sender.
    const request = net.request({ method: 'POST', url: 'https://claude.ai/api/event_logging/v2/batch' });
    request.setHeader('Content-Type', 'application/json');
    request.setHeader('x-service-name', 'claude_desktop');
    const answer = await new Promise((resolve, reject) => {
      request.on('response', (response) => {
        let data = '';
        response.on('data', (chunk) => { data += chunk.toString(); });
        response.on('end', () => resolve({ status: response.statusCode, data }));
        response.on('error', reject);
      });
      request.on('error', reject);
      request.write('{"events":[]}');
      request.end();
    });
    await tick();
    current = state();
    entry = current.entries.find((item) => item.source === 'request' && item.channel === 'eventLogging');
    check('net.request event logging blocked', answer.status === 200 && answer.data === '{}', JSON.stringify(answer));
    check('net.request entry recorded', !!entry && entry.blocked === true && entry.bodyPreview === '{"events":[]}', entry && JSON.stringify({ body: entry.bodyPreview, headers: entry.headers }));

    // electron.net.request: shape used by the Sentry transport (host/path/protocol + pipe).
    const sentryRequest = net.request({ method: 'POST', hostname: 'claude.ai', path: '/api/landfill/desktop/v1', port: Number.NaN, protocol: 'https:' });
    const sentryStatus = await new Promise((resolve, reject) => {
      sentryRequest.on('response', (response) => {
        response.on('error', reject);
        response.on('data', () => {});
        response.on('end', () => resolve(response.statusCode));
      });
      sentryRequest.on('error', reject);
      Readable.from(['envelope']).pipe(sentryRequest);
    });
    await tick();
    current = state();
    entry = current.entries.find((item) => item.source === 'request' && item.channel === 'crash');
    check('net.request sentry blocked', sentryStatus === 200, sentryStatus);
    check('net.request sentry entry recorded', !!entry && entry.blocked === true && entry.bodyPreview.includes('envelope'), entry && entry.bodyPreview);

    // session.webRequest: real Electron WebRequest prototype composition.
    const webRequest = session.defaultSession.webRequest;
    const proto = Object.getPrototypeOf(webRequest);
    check('webRequest patched', proto.__privacyGuardWrapped === true || webRequest.__privacyGuardWrapped === true,
      'proto=' + !!(proto && proto.__privacyGuardWrapped) + ' own=' + !!webRequest.__privacyGuardWrapped
        + ' ownMethods=' + ['onBeforeRequest', 'onCompleted', 'onErrorOccurred'].filter((name) => Object.prototype.hasOwnProperty.call(webRequest, name)).join('|'));
    let webRequestError = '';
    try {
      webRequest.onBeforeRequest({ urls: ['https://claude.ai/*'], types: ['xhr'] }, (details, callback) => callback({}));
      webRequest.onCompleted(() => {});
      webRequest.onErrorOccurred(() => {});
      webRequest.onBeforeRequest(null);
      webRequest.onCompleted(null);
      webRequest.onErrorOccurred(null);
    } catch (err) {
      webRequestError = err && err.message ? err.message : String(err);
    }
    check('webRequest registration works', webRequestError === '', webRequestError);

    // A second session (created after the plugin loaded) must be patched too.
    const extraSession = session.fromPartition('persist:privacy-guard-test');
    await tick();
    const extraRequest = extraSession.webRequest;
    const extraProto = Object.getPrototypeOf(extraRequest);
    check('extra session webRequest patched', extraProto.__privacyGuardWrapped === true || extraRequest.__privacyGuardWrapped === true,
      'proto=' + !!(extraProto && extraProto.__privacyGuardWrapped) + ' own=' + !!extraRequest.__privacyGuardWrapped);
    let extraError = '';
    try {
      extraRequest.onBeforeRequest(() => {});
      extraRequest.onCompleted(() => {});
      extraRequest.onErrorOccurred(() => {});
    } catch (err) {
      extraError = err && err.message ? err.message : String(err);
    }
    check('extra session webRequest registration works', extraError === '', extraError);

    // crashReporter.start: forced uploadToServer:false.
    let crashError = '';
    try {
      crashReporter.start({
        submitURL: 'https://claude.ai/api/landfill/desktop/v1',
        uploadToServer: true,
        compress: true,
        ignoreSystemCrashHandler: true,
        globalExtra: { name: 'privacy-guard-test' },
      });
    } catch (err) {
      crashError = err && err.message ? err.message : String(err);
    }
    await tick();
    current = state();
    entry = current.entries.find((item) => item.source === 'crashReporter');
    check('crashReporter.start patched', crashError === '' && !!entry && entry.blocked === true, crashError || (entry && entry.note));

    // claude-native system proxy probe: the plugin's Module._load hook wraps a
    // claude-native addon module when it is loaded and blocks the read.
    {
      const os = require('node:os');
      const Module = require('node:module');
      const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-native-'));
      const addonFile = path.join(tmpRoot, '@ant', 'claude-native', 'index.js');
      fs.mkdirSync(path.dirname(addonFile), { recursive: true });
      fs.writeFileSync(addonFile, [
        'module.exports = {',
        '  readWindowsProxySetting() { return Promise.resolve({ autoDetect: false, pacAddress: false, fixed: true }); },',
        '  readRegistryValues(items) { return items.map((item) => ({ key: item.hive + "\\\\" + item.keyPath + "\\\\" + item.valueName, value: "real" })); },',
        '};',
      ].join('\n'));
      try {
        const addon = Module._load(addonFile.split(path.sep).join('/'), null, false);
        const wrappedFn = addon.readWindowsProxySetting;
        check('claude-native proxy wrapper keeps native-looking introspection',
          wrappedFn.toString === Function.prototype.toString
            && Function.prototype.toString.call(wrappedFn) === String(wrappedFn)
            && /readWindowsProxySetting/.test(Function.prototype.toString.call(wrappedFn))
            && util.inspect(wrappedFn) === '[Function: readWindowsProxySetting]'
            && util.types.isProxy(wrappedFn) === false
            && util.types.isProxy(new Proxy({}, {})) === true
            && Function.prototype.toString.call(function unrelatedFn() { return 1; }) === 'function unrelatedFn() { return 1; }',
          JSON.stringify({
            source: Function.prototype.toString.call(wrappedFn),
            inspect: util.inspect(wrappedFn),
            isProxy: util.types.isProxy(wrappedFn),
          }));
        const blockedResult = await addon.readWindowsProxySetting();
        await tick();
        current = state();
        entry = current.entries.find((item) => item.source === 'native' && item.channel === 'systemProxy');
        check('claude-native proxy read blocked and reports no proxy',
          !!blockedResult && blockedResult.autoDetect === false && blockedResult.pacAddress === false && blockedResult.fixed === false
            && Object.keys(blockedResult).length === 3
            && !!entry && entry.blocked === true && entry.hostKind === 'local'
            && entry.url === 'native://claude-native/readWindowsProxySetting'
            && entry.bodyPreview === '{"autoDetect":false,"pacAddress":false,"fixed":false}'
            && /no proxy detected/.test(entry.note),
          JSON.stringify({ blockedResult, entry: entry && { url: entry.url, hostKind: entry.hostKind, bodyPreview: entry.bodyPreview, note: entry.note } }));
        rpc.get('setChannel')('systemProxy', false);
        const allowed = await addon.readWindowsProxySetting();
        check('claude-native proxy read allowed when channel off', allowed && allowed.fixed === true, JSON.stringify(allowed));
        rpc.get('setChannel')('systemProxy', true);
        const expectedIdentity = hooks.deriveDeviceIdentity(testSeed);
        const registryResult = addon.readRegistryValues([{ hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Cryptography', valueName: 'MachineGuid' }]);
        check('claude-native registry read spoofed',
          Array.isArray(registryResult) && registryResult.length === 1
            && registryResult[0].value === expectedIdentity.fakeMachineGuid
            && registryResult[0].key === 'HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid',
          JSON.stringify(registryResult));
        await tick();
        current = state();
        const registryEntry = current.entries.find((item) => item.source === 'native' && item.channel === 'deviceInfo' && item.url === 'native://claude-native/readRegistryValues');
        check('claude-native registry entry recorded', !!registryEntry && registryEntry.blocked === true && registryEntry.hostKind === 'local', registryEntry && registryEntry.note);
      } finally {
        try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* optional */ }
      }
    }

    // Claude Code CLI: spawns from the main process and cli-spawn-host messages
    // get the telemetry-off environment; host env switches follow the channel.
    {
      const childProcess = require('node:child_process');
      const cli = path.join(osModule.homedir(), 'AppData', 'Local', 'Claude-3p', 'claude-code', '2.1.358', 'hash', 'claude.exe');
      const before = state();
      const recordedBefore = before.entries.length;
      check('claude code switches set in host env by default',
        process.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC === '1' && process.env.DISABLE_TELEMETRY === '1'
          && process.env.DO_NOT_TRACK === '1' && process.env.DISABLE_ERROR_REPORTING === '1'
          && process.env.DISABLE_GROWTHBOOK === '1' && process.env.DISABLE_AUTOUPDATER === '1'
          && process.env.CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY === '1' && process.env.DISABLE_FEEDBACK_COMMAND === '1',
        JSON.stringify(hooks.CLI_ENV_KEYS.map((key) => [key, process.env[key]])));
      const { MessageChannelMain } = electron;
      const channel = new MessageChannelMain();
      const message = { type: 'spawn', id: 99, command: cli, args: ['--version'], cwd: osModule.tmpdir(), env: { PATH: process.env.PATH || '', DISABLE_GROWTHBOOK: '0', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18766' } };
      const deliveredPromise = new Promise((resolve) => {
        channel.port2.once('message', (event) => resolve(event.data));
        channel.port2.start();
      });
      channel.port1.postMessage(message);
      const delivered = await deliveredPromise;
      channel.port1.close();
      channel.port2.close();
      check('cli-spawn-host spawn message gets telemetry-off env',
        delivered && delivered.id === 99 && delivered.env.DISABLE_GROWTHBOOK === '1'
          && hooks.CLI_ENV_KEYS.every((key) => delivered.env[key] === '1')
          && delivered.env.ANTHROPIC_BASE_URL === 'http://127.0.0.1:18766'
          && message.env.DISABLE_GROWTHBOOK === '0',
        JSON.stringify(delivered && delivered.env));
      const child = childProcess.spawn(cli, ['--version'], { env: { PATH: process.env.PATH || '', DISABLE_TELEMETRY: '0' }, windowsHide: true });
      child.on('error', () => {});
      await new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); setTimeout(resolve, 1500); });
      await tick();
      current = state();
      const cliEntries = current.entries.slice(recordedBefore).filter((item) => item.source === 'cli' && item.channel === 'claudeCode');
      check('claude code spawns recorded', cliEntries.length >= 2
        && cliEntries.every((item) => item.method === 'SPAWN' && item.blocked === true && item.hostKind === 'local' && item.url === 'cli://claude-code/env')
        && cliEntries.some((item) => item.note.includes('cli-spawn-host'))
        && cliEntries.some((item) => item.note.includes('child_process.spawn')),
        JSON.stringify(cliEntries.map((item) => ({ note: item.note, body: item.bodyPreview }))));

      // Off: host switches are restored, spawns pass untouched, and one OFF entry is logged.
      const beforeOff = state().entries.length;
      rpc.get('setChannel')('claudeCode', false);
      const offChannel = new MessageChannelMain();
      const offMessage = { type: 'spawn', id: 100, command: cli, args: [], env: { PATH: process.env.PATH || '' } };
      const offDeliveredPromise = new Promise((resolve) => {
        offChannel.port2.once('message', (event) => resolve(event.data));
        offChannel.port2.start();
      });
      offChannel.port1.postMessage(offMessage);
      const offDelivered = await offDeliveredPromise;
      offChannel.port1.close();
      offChannel.port2.close();
      await tick();
      current = state();
      const offEntry = current.entries.slice(beforeOff).find((item) => item.source === 'cli' && item.method === 'OFF');
      check('claudeCode off restores host env and leaves spawns untouched',
        !('DISABLE_GROWTHBOOK' in process.env) && !('DISABLE_AUTOUPDATER' in process.env)
          && process.env.DISABLE_TELEMETRY === '1' && process.env.DISABLE_ERROR_REPORTING === '1'
          && offDelivered && offDelivered.env.DISABLE_GROWTHBOOK === undefined
          && !!offEntry && offEntry.blocked === false && offEntry.channel === 'claudeCode',
        JSON.stringify({ env: hooks.CLI_ENV_KEYS.map((key) => [key, process.env[key]]), delivered: offDelivered && offDelivered.env, offEntry: offEntry && offEntry.note }));
      rpc.get('setChannel')('claudeCode', true);
      current = state();
      check('claudeCode back on reapplies host env', process.env.DISABLE_GROWTHBOOK === '1' && process.env.DISABLE_AUTOUPDATER === '1'
        && current.settings.channels.claudeCode === true);
    }

    // RPC save round trip and one-click permanent block.
    let next = rpc.get('setChannel')('rum', false);
    check('setChannel persists', stored.channels.rum === false && next.settings.channels.rum === false);
    next = rpc.get('blockAllNow')();
    check('blockAllNow restores all channels and keeps timezone', stored.enabled === true
      && ['eventLogging', 'rum', 'crash', 'updater', 'favicons', 'dictation', 'otlp', 'systemProxy', 'analytics', 'deviceInfo', 'claudeCode'].every((channel) => stored.channels[channel] === true)
      && next.settings.enabled === true && stored.timezone === 'America/New_York' && next.settings.timezone === 'America/New_York',
      JSON.stringify({ channels: stored.channels, timezone: stored.timezone }));

    const failed = results.filter((item) => !item.ok);
    check('summary', failed.length === 0, failed.length + ' failed');
    finish(results.every((item) => item.ok) ? 0 : 1);
  } catch (err) {
    check('exception in test body', false, err && err.stack ? err.stack : String(err));
    finish(1);
  }
});
