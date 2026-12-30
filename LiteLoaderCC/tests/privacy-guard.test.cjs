'use strict';
// node --test tests/*.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const util = require('node:util');
const logic = require('../builtin-plugins/privacy-guard/logic.cjs');
const hooks = require('../builtin-plugins/privacy-guard/hooks.cjs');

function makeRuntime(overrides = {}) {
  let settings = logic.normalizeSettings(overrides);
  const records = [];
  const options = {
    decide: (url) => logic.decide(url, settings),
    isBlocked: (channel) => settings.enabled === true && settings.channels[channel] === true,
    record(partial) {
      const entry = {
        id: records.length + 1,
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
      records.push(entry);
      return entry;
    },
    log: () => {},
    logOnce: () => {},
  };
  return {
    options,
    records,
    setSettings(next) { settings = logic.normalizeSettings(next); },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('defaults block every channel and observe', () => {
  const settings = logic.normalizeSettings({});
  assert.deepEqual(settings, {
    enabled: true,
    observe: true,
    channels: {
      eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true, analytics: true, deviceInfo: true, claudeCode: true,
    },
    timezone: 'UTC',
  });
  assert.equal(logic.isInitialized(settings), true);
  assert.equal(logic.isInitialized({}), false);
  assert.equal(logic.isInitialized({ enabled: true, observe: true, channels: { eventLogging: true, rum: true, crash: true } }), false,
    'settings saved by 1.0.0 do not carry the new channel switches yet');
  assert.equal(logic.isInitialized({
    enabled: true,
    observe: true,
    channels: { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true },
  }), false, 'settings saved by 1.1.0 are re-defaulted to add systemProxy');
  assert.equal(logic.isInitialized({
    enabled: true,
    observe: true,
    channels: { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true },
  }), false, 'settings saved by 1.2.0 are re-defaulted to add analytics');
  assert.equal(logic.isInitialized({
    enabled: true,
    observe: true,
    channels: { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true, analytics: true },
  }), false, 'settings saved by 1.3.x are re-defaulted to add deviceInfo');
  assert.equal(logic.isInitialized({
    enabled: true,
    observe: true,
    channels: { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true, analytics: true, deviceInfo: true },
  }), false, 'settings saved by 1.4.x are re-defaulted to add timezone');
  assert.equal(logic.isInitialized({
    enabled: true,
    observe: true,
    channels: { eventLogging: true, rum: true, crash: true, updater: true, favicons: true, dictation: true, otlp: true, systemProxy: true, analytics: true, deviceInfo: true },
  }), false, 'settings saved by 1.5.x are re-defaulted to add claudeCode');
  const partial = logic.normalizeSettings({ enabled: false, channels: { rum: false, otlp: false, systemProxy: false } });
  assert.equal(partial.enabled, false);
  assert.equal(partial.channels.rum, false);
  assert.equal(partial.channels.otlp, false);
  assert.equal(partial.channels.systemProxy, false);
  assert.equal(partial.channels.deviceInfo, true);
  assert.equal(partial.channels.claudeCode, true);
  assert.equal(partial.channels.eventLogging, true);
  assert.equal(partial.channels.updater, true);
  assert.equal(partial.observe, true);
  assert.equal(partial.timezone, 'UTC');
  assert.equal(logic.normalizeSettings({ timezone: 'Asia/Tokyo' }).timezone, 'Asia/Tokyo');
  assert.equal(logic.normalizeSettings({ timezone: 'Not/AZone' }).timezone, 'UTC');
  assert.equal(logic.isValidTimezone('America/New_York'), true);
  assert.equal(logic.isValidTimezone('Not/AZone'), false);
  assert.equal(logic.TIMEZONES.includes('UTC'), true);
});

test('classifies all outbound channels', () => {
  assert.equal(logic.decide('https://claude.ai/api/event_logging/v2/batch', {}).channel, 'eventLogging');
  assert.equal(logic.decide('https://api.anthropic.com/api/event_logging/v2/batch', {}).channel, 'eventLogging');
  assert.equal(logic.decide('https://claude.ai/api/v2/rum', {}).channel, 'rum');
  assert.equal(logic.decide('https://browser-intake-datadoghq.com/api/v2/rum', {}).channel, 'rum');
  assert.equal(logic.decide('https://browser-intake-us5-datadoghq.com/x', {}).channel, 'rum');
  assert.equal(logic.decide('https://browser-intake-datadoghq.eu/x', {}).channel, 'rum');
  assert.equal(logic.decide('https://browser-intake-ddog-gov.com/x', {}).channel, 'rum');
  assert.equal(logic.decide('https://claude.ai/api/landfill/desktop/v1', {}).channel, 'crash');
  assert.equal(logic.decide('https://o123.ingest.sentry.io/api/1/envelope/', {}).channel, 'crash');
  assert.equal(logic.decide('https://f.a.k/e', {}).channel, 'crash');
  assert.equal(logic.decide('https://claude.ai/api/landfillx', {}).channel, null);
  assert.equal(logic.decide('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=x&version=20.3155.2', {}).channel, 'updater');
  assert.equal(logic.decide('https://releases.claude.com/api/desktop/win32/x64/msix/update?device_id=x', {}).channel, 'updater');
  assert.equal(logic.decide('https://api.anthropic.com/api/desktop/linux/x64/update', {}).channel, 'updater');
  assert.equal(logic.decide('https://api.anthropic.com/api/desktop/session-host/license', {}).channel, null);
  assert.equal(logic.decide('https://example.com/api/desktop/win32/x64/msix/update', {}).channel, null);
  assert.equal(logic.decide('https://www.google.com/s2/favicons?domain=example.com', {}).channel, 'favicons');
  assert.equal(logic.decide('https://google.com/s2/favicons?domain=example.com', {}).channel, 'favicons');
  assert.equal(logic.decide('https://t0.gstatic.com/faviconV2?client=SOCIAL&url=https://example.com', {}).channel, 'favicons');
  assert.equal(logic.decide('https://www.google.com/search?q=favicon', {}).channel, null);
  assert.equal(logic.decide('https://example.com/s2/favicons?domain=x', {}).channel, null);
  assert.equal(logic.decide('wss://claude.ai/api/ws/speech_to_text/voice_stream?use_case=sable_otter&organization_uuid=x', {}).channel, 'dictation');
  assert.equal(logic.decide('https://claude.ai/v1/desktop/dictation/ticket', {}).channel, 'dictation');
  assert.equal(logic.decide('http://127.0.0.1:18766/v1/desktop/dictation/ticket', {}).channel, 'dictation');
  assert.equal(logic.decide('https://claude.ai/v1/desktop/otlp/v1/logs', {}).channel, 'otlp');
  assert.equal(logic.decide('http://127.0.0.1:18766/v1/desktop/otlp/v1/logs', {}).channel, 'otlp');
  assert.equal(logic.decide('https://claude.ai/v1/desktop/otlpx', {}).channel, null);
  assert.equal(logic.decide('https://collector.example.com/v1/logs', {}).channel, 'otlp');
  assert.equal(logic.decide('https://collector.example.com/otlp/v1/traces', {}).channel, 'otlp');
  assert.equal(logic.decide('https://collector.example.com/v1/metrics', {}).channel, 'otlp');
  assert.equal(logic.decide('https://example.com/v1/logsx', {}).channel, null);
  assert.equal(logic.decide('https://claude.ai/api/mojito/v1', {}).channel, 'analytics');
  assert.equal(logic.decide('http://127.0.0.1:18766/api/mojito/v1', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/organizations/abc-123/experiences/track', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/organizations/abc-123/experiences/tracked', {}).channel, null);
  assert.equal(logic.decide('https://claude.ai/api/frame/track?org=abc', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/frame/track/0b0b0b0b-1111-2222-3333-444444444444', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/frame/telemetry', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/frame/frames', {}).channel, null);
  assert.equal(logic.decide('https://api.anthropic.com/claudeai-rpc/anthropic.claudeai_edge.v1.ClientMetricsService/ReportMetrics', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/claudeai-rpc/anthropic.claudeai.v1.ConversationService/ReportAccountComposerNotice', {}).channel, null);
  assert.equal(logic.decide('https://claude.ai/v1/desktop/diagnostic_counts', {}).channel, 'analytics');
  assert.equal(logic.decide('https://claude.ai/api/organizations/abc/analytics/spend/projection', {}).channel, null,
    'user-facing analytics dashboards stay functional');
});

test('decide blocks by master and channel switches', () => {
  const url = 'https://claude.ai/api/event_logging/v2/batch';
  const base = logic.decide(url, {});
  assert.deepEqual(
    { channel: base.channel, block: base.block, observe: base.observe },
    { channel: 'eventLogging', block: true, observe: true });
  assert.equal(logic.decide(url, { enabled: false }).block, false);
  assert.equal(logic.decide(url, { enabled: false }).observe, true);
  assert.equal(logic.decide(url, { channels: { eventLogging: false } }).block, false);
  assert.equal(logic.decide(url, { observe: false }).observe, false);
  assert.equal(logic.decide('https://claude.ai/api/v2/rum', { channels: { rum: false } }).block, false);
  assert.equal(logic.decide('https://claude.ai/api/landfill/desktop/v1', { channels: { crash: false } }).block, false);
  assert.equal(logic.decide('https://api.anthropic.com/api/desktop/win32/x64/msix/update', { channels: { updater: false } }).block, false);
  assert.equal(logic.decide('https://api.anthropic.com/api/desktop/win32/x64/msix/update', {}).block, true);
  assert.equal(logic.decide('https://www.google.com/s2/favicons?domain=x', { channels: { favicons: false } }).block, false);
  assert.equal(logic.decide('https://www.google.com/s2/favicons?domain=x', {}).block, true);
  assert.equal(logic.decide('wss://claude.ai/api/ws/speech_to_text/voice_stream', { channels: { dictation: false } }).block, false);
  assert.equal(logic.decide('wss://claude.ai/api/ws/speech_to_text/voice_stream', {}).block, true);
  assert.equal(logic.decide('https://claude.ai/v1/desktop/otlp/v1/logs', { channels: { otlp: false } }).block, false);
  assert.equal(logic.decide('https://claude.ai/v1/desktop/otlp/v1/logs', {}).block, true);
  assert.equal(logic.decide('https://claude.ai/api/mojito/v1', { channels: { analytics: false } }).block, false);
  assert.equal(logic.decide('https://claude.ai/api/mojito/v1', {}).block, true);
});

test('classifies Claude/Anthropic hosts and ignores unrelated ones', () => {
  const api = logic.decide('https://api.anthropic.com/v1/messages', {});
  assert.equal(api.claudeHost, true);
  assert.equal(api.block, false);
  assert.equal(api.observe, true);
  assert.equal(logic.decide('https://claude.ai/api/organizations', {}).claudeHost, true);
  assert.equal(logic.decide('https://api.claude.ai/x', {}).claudeHost, true);
  assert.equal(logic.decide('https://console.claude.com/x', {}).claudeHost, true);
  assert.equal(logic.decide('https://x.claudeusercontent.com/y', {}).claudeHost, true);
  assert.equal(logic.decide('https://api.anthropic.com.evil.test/x', {}).claudeHost, false);
  assert.equal(logic.decide('https://example.com/foo', {}).observe, false);
  assert.equal(logic.decide('http://127.0.0.1:18766/v1/messages', {}).observe, false);
  assert.equal(logic.decide('https://www.google.com/search?q=x', {}).observe, false);
  const favicon = logic.decide('https://www.google.com/s2/favicons?domain=x', {});
  assert.equal(favicon.channel, 'favicons');
  assert.equal(favicon.claudeHost, false);
  assert.equal(favicon.telemetryHost, true);
  assert.equal(favicon.observe, true);
  assert.equal(favicon.block, true);
  const gstatic = logic.decide('https://t0.gstatic.com/faviconV2?url=x', {});
  assert.equal(gstatic.telemetryHost, true);
  assert.equal(logic.decide('not a url', {}), null);
  assert.equal(logic.decide('file:///etc/passwd', {}), null);
});

test('matches webRequest URL patterns and filters', () => {
  assert.equal(logic.matchPattern('https://claude.ai/*', 'https://claude.ai/api/x?y=1'), true);
  assert.equal(logic.matchPattern('https://claude.ai/*', 'https://api.anthropic.com/x'), false);
  assert.equal(logic.matchPattern('*://*/*', 'https://anything.test/x'), true);
  assert.equal(logic.matchPattern('http://*/*', 'https://claude.ai/'), false);
  assert.equal(logic.matchPattern('https://*.claude.ai/*', 'https://api.claude.ai/x'), true);
  assert.equal(logic.matchPattern('https://*.claude.ai/*', 'https://claude.ai/x'), true);
  assert.equal(logic.matchPattern('https://*.claude.ai/*', 'https://evilclaude.ai/x'), false);
  assert.equal(logic.matchPattern('<all_urls>', 'https://claude.ai'), true);
  const filter = { urls: ['https://claude.ai/*'], types: ['mainFrame', 'script'] };
  assert.equal(logic.matchFilter(filter, { url: 'https://claude.ai/a.js', resourceType: 'script' }), true);
  assert.equal(logic.matchFilter(filter, { url: 'https://claude.ai/a.js', resourceType: 'xhr' }), false);
  assert.equal(logic.matchFilter(filter, { url: 'https://other.test/a.js', resourceType: 'script' }), false);
  assert.equal(logic.matchFilter(null, { url: 'https://claude.ai/' }), true);
  assert.equal(logic.matchFilter({}, { url: 'https://claude.ai/' }), true);
});

test('masks credential headers and keeps ordinary ones', () => {
  const clean = logic.sanitizeHeaders({
    Authorization: 'Bearer secret',
    Cookie: 'a=b',
    'x-api-key': 'k',
    'Content-Type': 'application/json',
    'anthropic-device-id': 'device',
    'x-service-name': 'claude_desktop',
  });
  assert.deepEqual(clean, [
    ['Authorization', 'Bearer •••'],
    ['Cookie', '•••'],
    ['x-api-key', '•••'],
    ['Content-Type', 'application/json'],
    ['anthropic-device-id', '•••'],
    ['x-service-name', 'claude_desktop'],
  ]);
  const fromHeaders = logic.sanitizeHeaders(new Headers({ 'x-service-name': 'claude_desktop', authorization: 'Basic abc' }));
  assert.deepEqual(fromHeaders, [
    ['authorization', 'Basic •••'],
    ['x-service-name', 'claude_desktop'],
  ]);
  assert.deepEqual(logic.sanitizeHeaders([['X-Goog-Api-Key', 'abc'], ['accept', 'application/json']]), [
    ['X-Goog-Api-Key', '•••'],
    ['accept', 'application/json'],
  ]);
});

test('caps long previews with a truncation note', () => {
  const long = 'x'.repeat(logic.PREVIEW_LIMIT + 50);
  const preview = logic.previewText(long);
  assert.ok(preview.startsWith('x'.repeat(logic.PREVIEW_LIMIT)));
  assert.ok(preview.includes('truncated'));
  assert.equal(logic.previewText('short'), 'short');
});

test('blocks event logging fetch without touching the network', async () => {
  const rt = makeRuntime();
  let calls = 0;
  const net = { fetch: async () => { calls++; return new Response('{}'); } };
  assert.equal(hooks.installFetchHook(net, rt.options), true);
  assert.equal(hooks.installFetchHook(net, rt.options), true, 'second install is a no-op');
  const response = await net.fetch('https://claude.ai/api/event_logging/v2/batch', {
    method: 'POST',
    headers: { Authorization: 'Bearer tok', 'content-type': 'application/json' },
    body: '{"events":[1]}',
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/json');
  assert.equal(await response.text(), '{}');
  assert.equal(calls, 0);
  const entry = rt.records[0];
  assert.equal(entry.source, 'fetch');
  assert.equal(entry.channel, 'eventLogging');
  assert.equal(entry.blocked, true);
  assert.equal(entry.method, 'POST');
  assert.equal(entry.host, 'claude.ai');
  assert.equal(entry.path, '/api/event_logging/v2/batch');
  assert.deepEqual(entry.headers, [['Authorization', 'Bearer •••'], ['content-type', 'application/json']]);
  await tick();
  assert.equal(entry.bodyPreview, '{"events":[1]}');
  assert.equal(entry.bytes, 14);
});

test('blocks RUM with 202 and observes allowed Claude traffic', async () => {
  const rt = makeRuntime();
  const calls = [];
  const net = {
    fetch: async (input) => {
      calls.push(input);
      return new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json', 'content-length': '11' } });
    },
  };
  hooks.installFetchHook(net, rt.options);
  const rum = await net.fetch('https://claude.ai/api/v2/rum', { method: 'POST', body: 'abc' });
  assert.equal(rum.status, 202);
  assert.equal(calls.length, 0);
  assert.equal(rt.records[0].channel, 'rum');
  assert.equal(rt.records[0].blocked, true);

  const ok = await net.fetch('https://claude.ai/api/organizations', { method: 'GET', headers: { Cookie: 'x=1' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(calls, ['https://claude.ai/api/organizations']);
  const entry = rt.records[1];
  assert.equal(entry.blocked, false);
  assert.equal(entry.status, 200);
  assert.equal(entry.responseBytes, 11);
  assert.equal(entry.channel, null);
  assert.equal(entry.hostKind, 'claude');
  assert.deepEqual(entry.headers, [['Cookie', '•••']]);

  await net.fetch('https://example.com/data');
  assert.equal(calls.length, 2);
  assert.equal(rt.records.length, 2);
});

test('global fetch hook (undici) applies the same rules to main-process fetch', async () => {
  const rt = makeRuntime();
  const calls = [];
  const fakeGlobal = {
    fetch: async (input) => {
      calls.push(String(input));
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  assert.equal(hooks.installGlobalFetchHook(rt.options, fakeGlobal), true);
  assert.equal(hooks.installGlobalFetchHook(rt.options, fakeGlobal), true, 'second install is a no-op');

  const blocked = await fakeGlobal.fetch('https://api.anthropic.com/claudeai-rpc/anthropic.claudeai_edge.v1.ClientMetricsService/ReportMetrics', {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: 'Bearer tok' },
    body: '{"top_site_loads":[]}',
  });
  assert.equal(blocked.status, 200);
  assert.equal(await blocked.text(), '{}');
  assert.equal(calls.length, 0, 'blocked call never reaches the original fetch');
  await tick();
  const blockedEntry = rt.records[0];
  assert.equal(blockedEntry.source, 'nodeFetch');
  assert.equal(blockedEntry.channel, 'analytics');
  assert.equal(blockedEntry.blocked, true);
  assert.equal(blockedEntry.bodyPreview, '{"top_site_loads":[]}');

  const allowed = await fakeGlobal.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{"model":"x"}' });
  assert.equal(allowed.status, 200);
  assert.deepEqual(calls, ['https://api.anthropic.com/v1/messages']);
  assert.equal(rt.records[1].source, 'nodeFetch');
  assert.equal(rt.records[1].blocked, false);
  assert.equal(rt.records[1].hostKind, 'claude');

  await fakeGlobal.fetch('https://example.com/other');
  assert.equal(calls.length, 2);
  assert.equal(rt.records.length, 2);
});

test('blocks updater, favicon and OTLP fetch calls with 200 {} and no network', async () => {
  const rt = makeRuntime();
  let calls = 0;
  const net = { fetch: async () => { calls++; return new Response('{}'); } };
  hooks.installFetchHook(net, rt.options);
  const updater = await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=x&version=20.3155.2', { cache: 'no-store' });
  assert.equal(updater.status, 200);
  assert.equal(await updater.text(), '{}');
  const favicon = await net.fetch('https://www.google.com/s2/favicons?domain=example.com');
  assert.equal(favicon.status, 200);
  const gstatic = await net.fetch('https://t0.gstatic.com/faviconV2?url=https://example.com');
  assert.equal(gstatic.status, 200);
  const otlp = await net.fetch('https://claude.ai/v1/desktop/otlp/v1/logs', { method: 'POST', body: '{"resourceLogs":[]}' });
  assert.equal(otlp.status, 200);
  assert.equal(calls, 0);
  assert.deepEqual(rt.records.map((entry) => [entry.channel, entry.blocked]), [
    ['updater', true], ['favicons', true], ['favicons', true], ['otlp', true],
  ]);
  await tick();
  assert.equal(rt.records[3].bodyPreview, '{"resourceLogs":[]}');
  assert.equal(rt.records[1].hostKind, 'telemetry');
});

test('blocked fetch returns a sentinel response even when the fetch would fail', async () => {
  const rt = makeRuntime();
  const net = { fetch: async () => { throw new Error('network should not be used'); } };
  hooks.installFetchHook(net, rt.options);
  const response = await net.fetch('https://claude.ai/api/landfill/desktop/v1', { method: 'POST', body: '{"x":1}' });
  assert.equal(response.status, 200);
  assert.equal(rt.records[0].channel, 'crash');
  await tick();
  assert.equal(rt.records[0].bodyPreview, '{"x":1}');
});

test('tees a forwarded request stream so the preview does not consume the body', async () => {
  const rt = makeRuntime();
  let seen = '';
  const net = {
    fetch: async (input, init) => {
      seen = await new Response(init.body).text();
      return new Response('{}', { status: 200 });
    },
  };
  hooks.installFetchHook(net, rt.options);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"hello":"world"}'));
      controller.close();
    },
  });
  const response = await net.fetch('https://claude.ai/api/v1/messages?beta=true', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: stream,
    duplex: 'half',
  });
  assert.equal(response.status, 200);
  await wait(10);
  assert.equal(seen, '{"hello":"world"}');
  assert.equal(rt.records[0].blocked, false);
  assert.equal(rt.records[0].bodyPreview, '{"hello":"world"}');
  assert.equal(rt.records[0].bytes, 17);
});

test('blocks dictation WebSocket via net.WebSocket hook without opening it', async () => {
  const rt = makeRuntime();
  const opened = [];
  class FakeWebSocket {
    constructor(url, opts) { opened.push({ url, opts }); this.url = url; }
    addEventListener() {}
  }
  const net = { WebSocket: FakeWebSocket };
  assert.equal(hooks.installWebSocketHook(net, rt.options), true);
  assert.equal(hooks.installWebSocketHook(net, rt.options), true, 'second install is a no-op');

  const blocked = new net.WebSocket('wss://claude.ai/api/ws/speech_to_text/voice_stream?use_case=sable_otter', {
    session: {},
    headers: { Cookie: 'session=secret', 'x-config-keyterms': 'a' },
  });
  assert.equal(opened.length, 0);
  const events = [];
  blocked.addEventListener('error', (event) => events.push(['error', event.message]));
  blocked.addEventListener('close', (event) => events.push(['close', event.code]));
  await tick();
  await tick();
  assert.equal(events[0][0], 'error');
  assert.match(events[0][1], /blocked by Privacy Guard/);
  assert.equal(events[1][0], 'close');
  assert.equal(events[1][1], 1006);
  blocked.send('ignored');
  blocked.close();
  const entry = rt.records[0];
  assert.equal(entry.source, 'websocket');
  assert.equal(entry.method, 'WS');
  assert.equal(entry.channel, 'dictation');
  assert.equal(entry.blocked, true);
  assert.equal(entry.host, 'claude.ai');
  assert.equal(entry.path, '/api/ws/speech_to_text/voice_stream');
  assert.deepEqual(entry.headers, [['Cookie', '•••'], ['x-config-keyterms', 'a']]);

  const allowed = new net.WebSocket('wss://claude.ai/api/ws/other', { session: {} });
  assert.equal(opened.length, 1);
  assert.equal(allowed instanceof net.WebSocket, true);
  assert.equal(rt.records.length, 1);

  rt.setSettings({ channels: { dictation: false } });
  new net.WebSocket('wss://claude.ai/api/ws/speech_to_text/voice_stream', { session: {} });
  assert.equal(opened.length, 2);
  assert.equal(rt.records.length, 1);
});

test('records fetch errors and rethrows them', async () => {
  const rt = makeRuntime();
  const net = { fetch: async () => { throw new Error('boom'); } };
  hooks.installFetchHook(net, rt.options);
  await assert.rejects(() => net.fetch('https://claude.ai/api/x'), /boom/);
  assert.equal(rt.records[0].status, null);
  assert.equal(rt.records[0].error, 'boom');
});

test('blocks Event Logging and Sentry through net.request with fake responses', async () => {
  const rt = makeRuntime();
  let originalCalls = 0;
  const net = { request: () => { originalCalls++; throw new Error('should not be sent'); } };
  assert.equal(hooks.installRequestHook(net, rt.options), true);

  // Shape used by Claude's main-process EventLogging sender.
  const request = net.request({ method: 'POST', url: 'https://claude.ai/api/event_logging/v2/batch' });
  request.setHeader('Content-Type', 'application/json');
  request.setHeader('x-service-name', 'claude_desktop');
  const answer = await new Promise((resolve, reject) => {
    request.on('response', (response) => {
      let data = '';
      response.on('data', (chunk) => { data += chunk.toString(); });
      response.on('end', () => resolve({ statusCode: response.statusCode, data }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.write('{"events":[]}');
    request.end();
  });
  assert.deepEqual(answer, { statusCode: 200, data: '{}' });
  assert.equal(originalCalls, 0);
  const entry = rt.records[0];
  assert.equal(entry.source, 'request');
  assert.equal(entry.channel, 'eventLogging');
  assert.equal(entry.blocked, true);
  assert.equal(entry.bodyPreview, '{"events":[]}');
  assert.equal(entry.status, 200);
  assert.deepEqual(entry.headers, [['Content-Type', 'application/json'], ['x-service-name', 'claude_desktop']]);

  // Shape used by the Sentry transport (options host/path/protocol, piped body).
  const sentryRequest = net.request({
    method: 'POST',
    hostname: 'claude.ai',
    path: '/api/landfill/desktop/v1',
    port: Number.NaN,
    protocol: 'https:',
  });
  const sentryStatus = await new Promise((resolve, reject) => {
    sentryRequest.on('response', (response) => {
      response.on('error', reject);
      response.on('data', () => {});
      response.on('end', () => resolve(response.statusCode));
    });
    sentryRequest.on('error', reject);
    Readable.from(['envelope-body']).pipe(sentryRequest);
  });
  assert.equal(sentryStatus, 200);
  const sentryEntry = rt.records[1];
  assert.equal(sentryEntry.channel, 'crash');
  assert.equal(sentryEntry.host, 'claude.ai');
  assert.equal(sentryEntry.path, '/api/landfill/desktop/v1');
  assert.ok(sentryEntry.bodyPreview.includes('envelope-body'));
  assert.equal(originalCalls, 0);
});

test('observes allowed net.request without changing behavior', async () => {
  const rt = makeRuntime();
  const calls = [];
  const fakeRequest = () => {
    const request = new EventEmitter();
    request.setHeader = (name, value) => { request.headers = { ...(request.headers || {}), [name]: value }; };
    request.write = (chunk) => { request.body = (request.body || '') + String(chunk); return true; };
    request.end = (chunk) => {
      if (chunk) request.body = (request.body || '') + String(chunk);
      setImmediate(() => {
        request.emit('response', { statusCode: 200, headers: { 'content-length': '2' } });
        request.emit('finish');
      });
    };
    return request;
  };
  const net = { request: (options) => { calls.push(options); return fakeRequest(); } };
  hooks.installRequestHook(net, rt.options);

  const request = net.request({ method: 'POST', hostname: 'api.anthropic.com', path: '/v1/messages', protocol: 'https:' });
  request.setHeader('x-api-key', 'secret');
  await new Promise((resolve) => {
    request.on('response', () => resolve());
    request.write('{"model":"x"}');
    request.end();
  });
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(request.body, '{"model":"x"}');
  const entry = rt.records[0];
  assert.equal(entry.blocked, false);
  assert.equal(entry.host, 'api.anthropic.com');
  assert.equal(entry.status, 200);
  assert.equal(entry.responseBytes, 2);
  assert.equal(entry.bodyPreview, '{"model":"x"}');
  assert.deepEqual(entry.headers.find(([name]) => name === 'x-api-key'), ['x-api-key', '•••']);

  net.request('https://example.com/x');
  assert.equal(calls.length, 2);
  assert.equal(rt.records.length, 1);
});

test('forces crashReporter uploads off only while the crash channel is blocked', () => {
  const rt = makeRuntime();
  const started = [];
  const crashReporter = { start(options) { started.push(options); } };
  assert.equal(hooks.installCrashReporterHook(crashReporter, rt.options), true);
  crashReporter.start({
    submitURL: 'https://claude.ai/api/landfill/desktop/v1',
    uploadToServer: true,
    compress: true,
    globalExtra: { name: 'Claude' },
  });
  assert.equal(started[0].uploadToServer, false);
  assert.equal(started[0].compress, true);
  assert.equal(started[0].submitURL, 'https://claude.ai/api/landfill/desktop/v1');
  assert.equal(rt.records[0].source, 'crashReporter');
  assert.equal(rt.records[0].blocked, true);
  assert.equal(rt.records[0].channel, 'crash');
  assert.equal(rt.records[0].url, 'https://claude.ai/api/landfill/desktop/v1');

  // Already disabled: no extra log entry, still no uploads.
  crashReporter.start({ submitURL: 'https://f.a.k/e', uploadToServer: false });
  assert.equal(started[1].uploadToServer, false);
  assert.equal(rt.records.length, 1);

  // Unblocked: options pass through untouched.
  rt.setSettings({ channels: { crash: false } });
  crashReporter.start({ submitURL: 'https://claude.ai/api/landfill/desktop/v1', uploadToServer: true });
  assert.equal(started[2].uploadToServer, true);
  assert.equal(rt.records.length, 1);
});

test('blocks claude-native readWindowsProxySetting while the systemProxy channel is on', async () => {
  const rt = makeRuntime();
  const proxyFlags = { autoDetect: false, pacAddress: false, fixed: true };
  const addon = { readWindowsProxySetting() { return Promise.resolve(proxyFlags); } };
  const original = addon.readWindowsProxySetting;
  const targetPropsBefore = Object.getOwnPropertyNames(addon);
  assert.equal(hooks.wrapNativeProxyAddon(addon, rt.options), true);
  assert.equal(hooks.wrapNativeProxyAddon(addon, rt.options), true, 'second call is a no-op');
  assert.deepEqual(Object.getOwnPropertyNames(addon), targetPropsBefore, 'no marker property is added to the addon');
  assert.equal(typeof addon.readWindowsProxySetting, 'function');
  assert.equal(addon.readWindowsProxySetting.name, original.name);
  assert.equal(addon.readWindowsProxySetting.length, original.length);
  assert.equal(String(addon.readWindowsProxySetting), String(original), 'String(fn) keeps the native binding text');
  const pending = addon.readWindowsProxySetting('arg');
  assert.equal(pending instanceof Promise, true, 'blocked call returns a Promise like the native binding');
  const blocked = await pending;
  assert.deepEqual(blocked, { autoDetect: false, pacAddress: false, fixed: false },
    'blocked call reports no proxy detected, in the addon result shape');
  assert.equal(JSON.stringify(blocked), '{"autoDetect":false,"pacAddress":false,"fixed":false}');
  assert.deepEqual(Object.keys(blocked), ['autoDetect', 'pacAddress', 'fixed']);
  assert.equal(Object.getPrototypeOf(blocked), Object.prototype);
  assert.deepEqual(Object.getOwnPropertyDescriptor(blocked, 'fixed'), { value: false, writable: true, enumerable: true, configurable: true });
  const { autoDetect, pacAddress, fixed } = blocked;
  const mapped = autoDetect ? 'auto_detect' : pacAddress ? 'pac_address' : fixed ? 'fixed' : 'none';
  assert.equal(mapped, 'none', 'Claude readLaunchProxySetting maps the spoofed value to none');
  assert.equal(rt.records.length, 1);
  assert.equal(rt.records[0].source, 'native');
  assert.equal(rt.records[0].method, 'READ');
  assert.equal(rt.records[0].url, 'native://claude-native/readWindowsProxySetting');
  assert.equal(rt.records[0].host, 'claude-native');
  assert.equal(rt.records[0].path, '/readWindowsProxySetting');
  assert.equal(rt.records[0].channel, 'systemProxy');
  assert.equal(rt.records[0].hostKind, 'local');
  assert.equal(rt.records[0].blocked, true);
  assert.equal(rt.records[0].bodyPreview, '{"autoDetect":false,"pacAddress":false,"fixed":false}');
  assert.match(rt.records[0].note, /no proxy detected/);

  rt.setSettings({ channels: { systemProxy: false } });
  const allowed = addon.readWindowsProxySetting();
  assert.deepEqual(await allowed, proxyFlags, 'unblocked call reaches the addon');
  assert.equal(rt.records.length, 1);

  // The snake_case export name is wrapped too (prototype-held methods).
  rt.setSettings({});
  class NativeAddon {
    read_windows_proxy_setting() { return Promise.resolve(proxyFlags); }
  }
  const instance = new NativeAddon();
  assert.equal(hooks.wrapNativeProxyAddon(instance, rt.options), true);
  assert.deepEqual(await instance.read_windows_proxy_setting(), { autoDetect: false, pacAddress: false, fixed: false });
  assert.equal(rt.records[1].url, 'native://claude-native/read_windows_proxy_setting');
});

test('native proxy wrapper keeps the native binding introspection indistinguishable', async () => {
  const rt = makeRuntime();
  const originalToStringText = Function.prototype.toString.call(Function.prototype.toString);
  const originalIsProxyText = String(util.types.isProxy);
  const unrelated = function unrelatedFn() { return 1; };
  const nativeFn = Array.isArray;
  const addon = { readWindowsProxySetting: nativeFn };
  assert.equal(hooks.wrapNativeProxyAddon(addon, rt.options), true);
  const wrapped = addon.readWindowsProxySetting;

  assert.equal(wrapped.name, nativeFn.name);
  assert.equal(wrapped.length, nativeFn.length);
  assert.deepEqual(Object.getOwnPropertyNames(wrapped), Object.getOwnPropertyNames(nativeFn));
  assert.equal(Object.getPrototypeOf(wrapped), Function.prototype);
  assert.equal(wrapped.prototype, nativeFn.prototype);
  assert.equal(wrapped.toString, Function.prototype.toString, 'fn.toString is Function.prototype.toString itself');
  assert.equal(wrapped.toString(), 'function isArray() { [native code] }');
  assert.equal(String(wrapped), 'function isArray() { [native code] }', 'String(fn) keeps the native name');
  assert.equal(Function.prototype.toString.call(wrapped), 'function isArray() { [native code] }',
    'Function.prototype.toString.call(fn) returns the binding text, not the anonymous proxy form');
  assert.equal(util.inspect(wrapped), util.inspect(nativeFn));
  assert.equal(util.types.isProxy(wrapped), false, 'util.types.isProxy reports the wrapped probe as a plain function');
  assert.equal(util.types.isProxy(nativeFn), false);
  assert.equal(util.types.isProxy(new Proxy({}, {})), true, 'other proxies are still reported as proxies');
  assert.equal(Object.prototype.toString.call(wrapped), '[object Function]');
  assert.equal(wrapped instanceof Function, true);
  assert.equal(Object.hasOwn(wrapped, 'toString'), false);

  // The two patches only affect the wrapped probe.
  assert.equal(Function.prototype.toString.call(Function.prototype.toString), originalToStringText);
  assert.equal(String(Function.prototype.toString), 'function toString() { [native code] }');
  assert.equal(Function.prototype.toString.call(unrelated), 'function unrelatedFn() { return 1; }');
  assert.equal(String(unrelated), 'function unrelatedFn() { return 1; }');
  assert.equal(String(util.types.isProxy), originalIsProxyText);
  assert.equal(util.types.isProxy(wrapped), false);
  const flags = Object.getOwnPropertyDescriptor(Function.prototype, 'toString');
  assert.deepEqual({ writable: flags.writable, enumerable: flags.enumerable, configurable: flags.configurable },
    { writable: true, enumerable: false, configurable: true });

  assert.deepEqual(await wrapped(), { autoDetect: false, pacAddress: false, fixed: false });
  assert.equal(rt.records.length, 1);
  rt.setSettings({ channels: { systemProxy: false } });
  assert.equal(await wrapped(), nativeFn(), 'unblocked call still reaches the original binding');
});

test('installNativeProxyHook wraps cached addon exports and chains Module._load', async () => {
  const rt = makeRuntime();
  const noProxy = { autoDetect: false, pacAddress: false, fixed: false };
  const cached = { readWindowsProxySetting() { return Promise.resolve({ fixed: true }); } };
  const loadedAddon = { readWindowsProxySetting() { return Promise.resolve({ fixed: true }); } };
  const other = { readWindowsProxySetting() { return 'not the addon'; } };
  const loadCalls = [];
  const FakeModule = {
    _cache: {
      'C:\\Users\\x\\AppData\\Local\\Programs\\Claude\\resources\\app.asar.unpacked\\node_modules\\@ant\\claude-native\\claude-native-binding.node': { exports: cached },
      'C:\\Users\\x\\node_modules\\other\\index.js': { exports: other },
    },
    _load(request) {
      loadCalls.push(request);
      if (request === '@ant/claude-native') return loadedAddon;
      return other;
    },
  };
  const previousLoad = FakeModule._load;
  assert.equal(hooks.installNativeProxyHook(rt.options, FakeModule), true);
  assert.notEqual(FakeModule._load, previousLoad);
  assert.deepEqual(await cached.readWindowsProxySetting(), noProxy, 'cached exports are wrapped');
  assert.equal(rt.records[0].channel, 'systemProxy');
  assert.equal(other.readWindowsProxySetting(), 'not the addon', 'unrelated cached modules are untouched');

  const returned = FakeModule._load('@ant/claude-native', null, false);
  assert.equal(returned, loadedAddon);
  assert.deepEqual(await loadedAddon.readWindowsProxySetting(), noProxy, 'module loaded later is wrapped on return');
  assert.equal(rt.records.length, 2);
  assert.deepEqual(loadCalls, ['@ant/claude-native']);
  assert.equal(FakeModule._load('some-other-module', null, false), other);
  assert.equal(other.readWindowsProxySetting(), 'not the addon');

  const chained = FakeModule._load;
  assert.equal(hooks.installNativeProxyHook(rt.options, FakeModule), true, 'second install is a no-op');
  assert.equal(FakeModule._load, chained, 'Module._load is not wrapped twice');
});

test('device spoof helpers replace identifying headers and updater query fields', () => {
  assert.equal(logic.deviceHeaderReplacement('Anthropic-Client-Device-Class', { deviceClass: '8' }), '8');
  assert.equal(logic.deviceHeaderReplacement('anthropic-client-total-memory-gb', { memoryGb: '8' }), '8');
  assert.equal(logic.deviceHeaderReplacement('anthropic-client-os-version', { osVersion: '10.0.19045' }), '10.0.19045');
  assert.equal(logic.deviceHeaderReplacement('anthropic-client-timezone', { timezone: 'Asia/Tokyo' }), 'Asia/Tokyo');
  assert.equal(logic.deviceHeaderReplacement('anthropic-client-timezone', {}), 'UTC');
  assert.equal(logic.deviceHeaderReplacement('anthropic-device-id', { deviceId: '00000000-0000-4000-8000-000000000000' }), '00000000-0000-4000-8000-000000000000');
  assert.equal(logic.deviceHeaderReplacement('anthropic-client-version', { deviceClass: '8' }), undefined);
  const fakeDeviceId = '00000000-0000-4000-8000-000000000000';
  const neutral = logic.neutralizeUpdaterUrl('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=20.3155.2&os_version=10.0.22631&maxVersion=1', fakeDeviceId);
  const parsed = new URL(neutral);
  assert.equal(parsed.searchParams.get('device_id'), fakeDeviceId);
  assert.equal(parsed.searchParams.get('version'), '20.3155.2');
  assert.equal(parsed.searchParams.get('os_version'), '10.0.19045');
  assert.equal(parsed.searchParams.get('maxVersion'), '1');
  assert.equal(new URL(logic.neutralizeUpdaterUrl('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=1', fakeDeviceId)).searchParams.has('device_id'), true);
  assert.equal(logic.neutralizeUpdaterUrl('https://api.anthropic.com/api/desktop/win32/x64/msix/update?version=1', fakeDeviceId), null);
  assert.equal(logic.neutralizeUpdaterUrl('not a url', fakeDeviceId), null);
});

test('deriveDeviceIdentity yields stable UUID-shaped fake identifiers', () => {
  const a = hooks.deriveDeviceIdentity('11111111-2222-4333-8444-555555555555');
  const b = hooks.deriveDeviceIdentity('11111111-2222-4333-8444-555555555555');
  const c = hooks.deriveDeviceIdentity('another-seed');
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(a.fakeMachineGuid, uuid);
  assert.match(a.fakeDeviceId, uuid);
  assert.notEqual(a.fakeMachineGuid, a.fakeDeviceId);
  assert.deepEqual(hooks.deriveDeviceIdentity(''), hooks.deriveDeviceIdentity(''));
  assert.notEqual(hooks.deriveDeviceIdentity('').fakeMachineGuid, a.fakeMachineGuid);
});

test('spoofs claude-native readRegistryValues for MachineGuid and Windows version values', () => {
  const rt = makeRuntime();
  const identity = hooks.deriveDeviceIdentity('seed-registry');
  rt.options.deviceIdentity = identity;
  const calls = [];
  const realValues = {
    'HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid': '00000000-0000-4000-8000-000000000001',
    'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\BuildLabEx': '19041.1.amd64fre.vb_release.191206-1406',
    'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\UBR': '1000',
    'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\EditionID': 'Professional',
    'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KB1\\CurrentState': 'installed',
  };
  const addon = {
    readRegistryValues(items) {
      calls.push(items);
      return items.map((item) => {
        const key = item.hive + '\\' + item.keyPath + '\\' + item.valueName;
        return key in realValues ? { key, value: realValues[key] } : { key };
      });
    },
  };
  const original = addon.readRegistryValues;
  assert.equal(hooks.wrapNativeRegistryAddon(addon, rt.options), true);
  assert.equal(hooks.wrapNativeRegistryAddon(addon, rt.options), true, 'second call is a no-op');
  assert.equal(addon.readRegistryValues.name, original.name);
  assert.equal(addon.readRegistryValues.length, original.length);
  assert.equal(String(addon.readRegistryValues), String(original));
  assert.equal(util.types.isProxy(addon.readRegistryValues), false);

  const out = addon.readRegistryValues([
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Cryptography', valueName: 'MachineGuid' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'BuildLabEx' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'UBR' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'EditionID' },
  ]);
  assert.equal(calls.length, 0, 'matched reads never reach the real addon');
  assert.deepEqual(out, [
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid', value: identity.fakeMachineGuid },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\BuildLabEx', value: '19045.1.amd64fre.vb_release.191206-1406' },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\UBR', value: '3803' },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\EditionID', value: 'Professional' },
  ]);
  assert.equal(rt.records.length, 1);
  assert.equal(rt.records[0].source, 'native');
  assert.equal(rt.records[0].method, 'READ');
  assert.equal(rt.records[0].url, 'native://claude-native/readRegistryValues');
  assert.equal(rt.records[0].host, 'claude-native');
  assert.equal(rt.records[0].path, '/readRegistryValues');
  assert.equal(rt.records[0].channel, 'deviceInfo');
  assert.equal(rt.records[0].hostKind, 'local');
  assert.equal(rt.records[0].blocked, true);
  assert.equal(rt.records[0].bodyPreview, JSON.stringify(out));
  assert.match(rt.records[0].note, /spoofed/);

  const mixed = addon.readRegistryValues([
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'UBR' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KB1', valueName: 'CurrentState' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'NoSuchValue' },
  ]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KB1', valueName: 'CurrentState' },
    { hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', valueName: 'NoSuchValue' },
  ]);
  assert.deepEqual(mixed, [
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\UBR', value: '3803' },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KB1\\CurrentState', value: 'installed' },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\NoSuchValue' },
  ]);

  calls.length = 0;
  const cased = addon.readRegistryValues([
    { hive: 'HKEY_LOCAL_MACHINE', keyPath: 'software\\microsoft\\cryptography', valueName: 'machineguid' },
  ]);
  assert.equal(calls.length, 0);
  assert.deepEqual(cased, [
    { key: 'HKEY_LOCAL_MACHINE\\software\\microsoft\\cryptography\\machineguid', value: identity.fakeMachineGuid },
  ]);

  calls.length = 0;
  addon.readRegistryValues([{ hive: 'hklm', keyPath: 'SOFTWARE\\Microsoft\\Cryptography', valueName: 'MachineGuid' }]);
  assert.equal(calls.length, 1, 'lowercase hive is not accepted by the real addon, so it stays a passthrough');
  assert.throws(() => addon.readRegistryValues('x'), TypeError);

  rt.setSettings({ channels: { deviceInfo: false } });
  calls.length = 0;
  const allowed = addon.readRegistryValues([{ hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Cryptography', valueName: 'MachineGuid' }]);
  assert.equal(calls.length, 1, 'channel off reaches the real addon');
  assert.equal(allowed[0].value, realValues['HKLM\\SOFTWARE\\Microsoft\\Cryptography\\MachineGuid']);
  assert.equal(rt.records.length, 3);
});

test('spoofs os.cpus() model and os.hostname() while deviceInfo is on', () => {
  const rt = makeRuntime();
  const realCpus = [{ model: 'AMD Ryzen 9 7950X 16-Core Processor', speed: 4500, times: { user: 1, nice: 0, sys: 2, idle: 3, irq: 0 } }];
  const fakeOs = { cpus() { return realCpus; }, hostname() { return 'WORKSTATION-TEST'; } };
  const originalCpus = fakeOs.cpus;
  const originalHostname = fakeOs.hostname;
  assert.equal(hooks.installOsInfoHook(rt.options, fakeOs), true);
  assert.equal(hooks.installOsInfoHook(rt.options, fakeOs), true, 'second install is a no-op');
  assert.notEqual(fakeOs.cpus, originalCpus);
  assert.notEqual(fakeOs.hostname, originalHostname);
  const cpus = fakeOs.cpus();
  assert.equal(cpus.length, 1);
  assert.equal(cpus[0].model, 'Generic x64 Processor');
  assert.equal(cpus[0].speed, 4500);
  assert.deepEqual(cpus[0].times, realCpus[0].times);
  assert.equal(realCpus[0].model, 'AMD Ryzen 9 7950X 16-Core Processor', 'original cpu objects are not mutated');
  assert.equal(fakeOs.hostname(), 'DESKTOP-8H2K4Q1');
  assert.equal(rt.records.length, 2);
  assert.equal(rt.records[0].source, 'native');
  assert.equal(rt.records[0].url, 'native://node-os/cpus');
  assert.equal(rt.records[0].host, 'node-os');
  assert.equal(rt.records[0].path, '/cpus');
  assert.equal(rt.records[0].channel, 'deviceInfo');
  assert.equal(rt.records[0].hostKind, 'local');
  assert.equal(rt.records[0].blocked, true);
  assert.deepEqual(JSON.parse(rt.records[0].bodyPreview), { cores: 1, model: 'Generic x64 Processor' });
  assert.equal(rt.records[1].url, 'native://node-os/hostname');
  assert.equal(rt.records[1].bodyPreview, '"DESKTOP-8H2K4Q1"');
  assert.equal(fakeOs.cpus.name, originalCpus.name);
  assert.equal(fakeOs.cpus.length, originalCpus.length);
  assert.equal(String(fakeOs.cpus), String(originalCpus));
  assert.equal(Function.prototype.toString.call(fakeOs.cpus), Function.prototype.toString.call(originalCpus));
  assert.equal(fakeOs.hostname.name, originalHostname.name);
  assert.equal(String(fakeOs.hostname), String(originalHostname));
  assert.equal(util.types.isProxy(fakeOs.cpus), false);
  assert.equal(util.types.isProxy(fakeOs.hostname), false);

  rt.setSettings({ channels: { deviceInfo: false } });
  assert.equal(fakeOs.hostname(), 'WORKSTATION-TEST');
  assert.equal(fakeOs.cpus(), realCpus);
  assert.equal(rt.records.length, 2);
});

test('installNativeProxyHook wraps cached and loaded claude-native readRegistryValues', () => {
  const rt = makeRuntime();
  const identity = hooks.deriveDeviceIdentity('');
  const readRegistryValues = function readRegistryValues(items) {
    return items.map((item) => {
      const key = item.hive + '\\' + item.keyPath + '\\' + item.valueName;
      return { key, value: 'real-guid' };
    });
  };
  const cached = { readRegistryValues };
  const loaded = { readRegistryValues };
  const FakeModule = {
    _cache: {
      'C:\\Claude\\resources\\app.asar.unpacked\\node_modules\\@ant\\claude-native\\claude-native-binding.node': { exports: cached },
    },
    _load(request) {
      return request === '@ant/claude-native' ? loaded : {};
    },
  };
  assert.equal(hooks.installNativeProxyHook(rt.options, FakeModule), true);
  const read = [{ hive: 'HKLM', keyPath: 'SOFTWARE\\Microsoft\\Cryptography', valueName: 'MachineGuid' }];
  assert.equal(cached.readRegistryValues(read)[0].value, identity.fakeMachineGuid, 'cached exports are wrapped');
  assert.equal(rt.records[0].channel, 'deviceInfo');
  FakeModule._load('@ant/claude-native');
  assert.equal(loaded.readRegistryValues(read)[0].value, identity.fakeMachineGuid, 'later loads are wrapped on return');
  assert.equal(rt.records.length, 2);
});

test('replaces device headers on allowed Claude fetch requests while deviceInfo is on', async () => {
  const rt = makeRuntime();
  rt.options.deviceIdentity = hooks.deriveDeviceIdentity('seed-headers');
  rt.options.timezone = 'Asia/Tokyo';
  const seen = [];
  const net = {
    fetch: async (input, init) => {
      seen.push({ input, init });
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  hooks.installFetchHook(net, rt.options);
  const headers = {
    'anthropic-client-platform': 'desktop_app',
    'anthropic-client-app': 'claude-desktop',
    'anthropic-client-version': '20.3155.2',
    'anthropic-client-device-class': 'gt16',
    'anthropic-client-total-memory-gb': '32',
    'anthropic-client-os-platform': 'win32',
    'anthropic-client-os-version': '10.0.22631',
    'anthropic-client-timezone': 'Asia/Shanghai',
    'anthropic-device-id': 'real-device-id',
    'anthropic-client-capabilities': 'computer_use_allowed_apps_v1',
    authorization: 'Bearer tok',
  };
  await net.fetch('https://api.anthropic.com/api/desktop/features', { method: 'GET', headers });
  assert.equal(seen.length, 1);
  const sent = seen[0].init.headers;
  assert.equal(sent['anthropic-client-device-class'], '8');
  assert.equal(sent['anthropic-client-total-memory-gb'], '8');
  assert.equal(sent['anthropic-client-os-version'], '10.0.19045');
  assert.equal(sent['anthropic-client-timezone'], 'Asia/Tokyo');
  assert.equal(sent['anthropic-device-id'], rt.options.deviceIdentity.fakeDeviceId);
  assert.equal(sent['anthropic-client-platform'], 'desktop_app');
  assert.equal(sent['anthropic-client-app'], 'claude-desktop');
  assert.equal(sent['anthropic-client-version'], '20.3155.2');
  assert.equal(sent['anthropic-client-os-platform'], 'win32');
  assert.equal(sent['anthropic-client-capabilities'], 'computer_use_allowed_apps_v1');
  assert.equal(sent.authorization, 'Bearer tok');
  assert.equal(headers['anthropic-client-device-class'], 'gt16', 'caller headers object is not mutated');
  const entry = rt.records[0];
  assert.equal(entry.blocked, false);
  assert.equal(entry.hostKind, 'claude');
  assert.match(entry.note, /device-info headers replaced/);
  assert.ok(entry.note.includes('anthropic-device-id'));
  assert.ok(entry.note.includes('anthropic-client-timezone'));
  const shown = Object.fromEntries(entry.headers);
  assert.equal(shown['anthropic-client-device-class'], '8');
  assert.equal(shown['anthropic-client-timezone'], 'Asia/Tokyo');
  assert.equal(shown['anthropic-device-id'], '•••');

  const headerInstance = new Headers({ 'Anthropic-Client-OS-Version': '10.0.22631', 'x-other': 'keep' });
  await net.fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: headerInstance, body: '{}' });
  assert.equal(seen[1].init.headers.get('anthropic-client-os-version'), '10.0.19045');
  assert.equal(seen[1].init.headers.get('x-other'), 'keep');
  assert.equal(headerInstance.get('anthropic-client-os-version'), '10.0.22631', 'caller Headers is not mutated');

  await net.fetch('https://api.anthropic.com/v1/messages', { headers: [['anthropic-client-total-memory-gb', '64'], ['x-other', 'keep']] });
  assert.deepEqual(seen[2].init.headers, [['anthropic-client-total-memory-gb', '8'], ['x-other', 'keep']]);

  const req = new Request('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'anthropic-device-id': 'real', 'x-other': 'keep' },
    body: '{}',
  });
  await net.fetch(req);
  assert.equal(seen[3].input, req);
  assert.equal(req.headers.get('anthropic-device-id'), rt.options.deviceIdentity.fakeDeviceId);
  assert.equal(req.headers.get('x-other'), 'keep');

  await net.fetch('https://example.com/x', { headers: { 'anthropic-device-id': 'real', 'anthropic-client-os-version': '10.0.22631' } });
  assert.equal(seen[4].init.headers['anthropic-device-id'], 'real');

  rt.setSettings({ channels: { deviceInfo: false } });
  await net.fetch('https://api.anthropic.com/api/desktop/features', { headers: { 'anthropic-client-os-version': '10.0.22631' } });
  assert.equal(seen[5].init.headers['anthropic-client-os-version'], '10.0.22631');
  assert.equal(rt.records.length, 5);
});

test('replaces device_id with a fake UUID and os_version on allowed updater checks', async () => {
  const rt = makeRuntime({ channels: { updater: false } });
  rt.options.deviceIdentity = hooks.deriveDeviceIdentity('seed-updater');
  const fakeId = rt.options.deviceIdentity.fakeDeviceId;
  const calls = [];
  const net = { fetch: async (input) => { calls.push(String(input)); return new Response('{}'); } };
  hooks.installFetchHook(net, rt.options);
  await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc-123&version=20.3155.2&os_version=10.0.22631');
  assert.equal(calls.length, 1);
  const sent = new URL(calls[0]);
  assert.equal(sent.searchParams.get('device_id'), fakeId);
  assert.notEqual(sent.searchParams.get('device_id'), 'abc-123');
  assert.equal(sent.searchParams.get('version'), '20.3155.2');
  assert.equal(sent.searchParams.get('os_version'), '10.0.19045');
  const entry = rt.records[0];
  assert.equal(entry.blocked, false);
  assert.equal(entry.channel, 'updater');
  assert.equal(entry.url, calls[0]);
  assert.match(entry.note, /updater query scrubbed/);

  await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=1&os_version=10.0.22631&maxVersion=2');
  const sent2 = new URL(calls[1]);
  assert.equal(sent2.searchParams.get('device_id'), fakeId);
  assert.equal(sent2.searchParams.get('maxVersion'), '2');
  assert.equal(sent2.searchParams.get('os_version'), '10.0.19045');

  rt.setSettings({ channels: { updater: false, deviceInfo: false } });
  await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=1&os_version=10.0.22631');
  assert.equal(new URL(calls[2]).searchParams.get('device_id'), 'abc');
  assert.equal(new URL(calls[2]).searchParams.get('os_version'), '10.0.22631');

  rt.setSettings({});
  const blocked = await net.fetch('https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=1&os_version=10.0.22631');
  assert.equal(blocked.status, 200);
  assert.equal(calls.length, 3);
  assert.equal(rt.records[rt.records.length - 1].blocked, true);
});

test('replaces device headers and updater query on allowed net.request calls while deviceInfo is on', async () => {
  const rt = makeRuntime();
  rt.options.deviceIdentity = hooks.deriveDeviceIdentity('seed-request');
  rt.options.timezone = 'Europe/Berlin';
  const calls = [];
  const fakeRequest = () => {
    const request = new EventEmitter();
    request.headers = {};
    request.setHeader = (name, value) => { request.headers[name] = value; };
    request.write = () => true;
    request.end = () => {
      setImmediate(() => {
        request.emit('response', { statusCode: 200, headers: {} });
        request.emit('finish');
      });
    };
    return request;
  };
  const net = { request: (options) => { calls.push(options); return fakeRequest(); } };
  hooks.installRequestHook(net, rt.options);
  const request = net.request({
    method: 'POST',
    url: 'https://api.anthropic.com/v1/messages',
    headers: { 'anthropic-client-total-memory-gb': '32', 'anthropic-device-id': 'real-id', 'anthropic-client-timezone': 'Asia/Shanghai', 'content-type': 'application/json' },
  });
  request.setHeader('anthropic-client-os-version', '10.0.22631');
  request.setHeader('x-other', 'keep');
  await new Promise((resolve) => {
    request.on('response', () => resolve());
    request.end();
  });
  await tick();
  const sent = calls[0];
  assert.equal(sent.headers['anthropic-client-total-memory-gb'], '8');
  assert.equal(sent.headers['anthropic-client-timezone'], 'Europe/Berlin');
  assert.equal(sent.headers['anthropic-device-id'], rt.options.deviceIdentity.fakeDeviceId);
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.equal(request.headers['anthropic-client-os-version'], '10.0.19045');
  assert.equal(request.headers['x-other'], 'keep');
  const entry = rt.records[0];
  assert.equal(entry.blocked, false);
  assert.match(entry.note, /device-info headers replaced/);
  assert.ok(entry.note.includes('anthropic-client-os-version'));
  assert.ok(entry.headers.some(([name, value]) => name === 'anthropic-client-timezone' && value === 'Europe/Berlin'));
  assert.ok(entry.headers.some(([name, value]) => name === 'anthropic-client-total-memory-gb' && value === '8'));
  assert.ok(entry.headers.some(([name, value]) => name === 'anthropic-device-id' && value === '•••'));

  calls.length = 0;
  rt.setSettings({ channels: { updater: false } });
  net.request({ method: 'GET', url: 'https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=abc&version=20.3155.2&os_version=10.0.22631' });
  await tick();
  const updaterUrl = new URL(calls[0].url);
  assert.equal(updaterUrl.searchParams.get('device_id'), rt.options.deviceIdentity.fakeDeviceId);
  assert.equal(updaterUrl.searchParams.get('os_version'), '10.0.19045');
  assert.equal(updaterUrl.searchParams.get('version'), '20.3155.2');
  assert.match(rt.records[rt.records.length - 1].note, /updater query scrubbed/);
});

function makeWebRequestClass() {
  function FakeWebRequest() {
    this.listeners = {};
    this.calls = [];
  }
  FakeWebRequest.prototype.onBeforeRequest = function onBeforeRequest(listener) {
    this.calls.push(['before', listener]);
    this.listeners.before = listener;
  };
  FakeWebRequest.prototype.onCompleted = function onCompleted(listener) {
    this.calls.push(['completed', listener]);
    this.listeners.completed = listener;
  };
  FakeWebRequest.prototype.onErrorOccurred = function onErrorOccurred(listener) {
    this.calls.push(['error', listener]);
    this.listeners.error = listener;
  };
  return FakeWebRequest;
}

test('composes webRequest listeners and blocks telemetry before the app listener', () => {
  const rt = makeRuntime();
  const FakeWebRequest = makeWebRequestClass();
  const webRequest = new FakeWebRequest();
  const fakeElectron = { session: { defaultSession: { webRequest } } };
  assert.equal(hooks.ensureWebRequestPatched(fakeElectron, rt.options), true);
  assert.equal(hooks.ensureWebRequestPatched(fakeElectron, rt.options), true, 'second call is a no-op');
  assert.equal(webRequest.calls.length, 3, 'all three dispatchers are registered eagerly');
  assert.deepEqual(webRequest.calls.map((call) => call[0]), ['before', 'completed', 'error']);

  // Electron keeps only the last listener per event, so our dispatcher is
  // installed once and forwards to Claude's current listener.
  const appCalls = [];
  webRequest.onBeforeRequest({ urls: ['https://claude.ai/*'], types: ['xhr'] }, (details, callback) => {
    appCalls.push(details.url);
    callback({});
  });
  assert.equal(webRequest.calls.length, 3, 'the app listener does not replace our dispatcher');
  const dispatcher = webRequest.listeners.before;
  assert.equal(typeof dispatcher, 'function');

  let answer = null;
  dispatcher({
    id: 1,
    url: 'https://claude.ai/api/event_logging/v2/batch',
    method: 'POST',
    resourceType: 'xhr',
    uploadData: [{ bytes: Buffer.from('{"e":1}') }],
  }, (result) => { answer = result; });
  assert.deepEqual(answer, { cancel: true });
  assert.deepEqual(appCalls, []);

  answer = null;
  dispatcher({ id: 2, url: 'https://claude.ai/api/organizations', method: 'GET', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, {});
  assert.deepEqual(appCalls, ['https://claude.ai/api/organizations']);

  // Filter mismatch: Claude's listener is skipped, the request still passes.
  answer = null;
  dispatcher({ id: 3, url: 'https://claude.ai/api/organizations', method: 'GET', resourceType: 'image' }, (result) => { answer = result; });
  assert.deepEqual(answer, {});
  assert.equal(appCalls.length, 1);
  assert.equal(rt.records.length, 2, 'static GET image is not logged');

  const blocked = rt.records[0];
  assert.equal(blocked.source, 'webRequest');
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.channel, 'eventLogging');
  assert.equal(blocked.bodyPreview, '{"e":1}');
  const allowed = rt.records[1];
  assert.equal(allowed.blocked, false);
  assert.equal(allowed.channel, null);

  const completedCalls = [];
  webRequest.onCompleted((details) => completedCalls.push(details.id));
  const completedDispatcher = webRequest.listeners.completed;
  completedDispatcher({ id: 2, url: 'https://claude.ai/api/organizations', statusCode: 200 });
  assert.equal(allowed.status, 200);
  assert.deepEqual(completedCalls, [2]);

  // A later listener replaces Claude's previous one, as with Electron itself.
  webRequest.onBeforeRequest((details, callback) => callback({ redirectURL: 'https://claude.ai/elsewhere' }));
  answer = null;
  dispatcher({ id: 4, url: 'https://claude.ai/api/x', method: 'POST', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, { redirectURL: 'https://claude.ai/elsewhere' });

  // Unregistering removes Claude's listener; our blocking stays active.
  webRequest.onBeforeRequest(null);
  answer = null;
  dispatcher({ id: 5, url: 'https://claude.ai/api/v2/rum', method: 'POST', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, { cancel: true });
  assert.equal(rt.records[rt.records.length - 1].channel, 'rum');

  // WebSocket upgrades for dictation are cancelled too.
  answer = null;
  dispatcher({ id: 6, url: 'wss://claude.ai/api/ws/speech_to_text/voice_stream?use_case=sable_otter', method: 'GET', resourceType: 'webSocket' }, (result) => { answer = result; });
  assert.deepEqual(answer, { cancel: true });
  const wsEntry = rt.records[rt.records.length - 1];
  assert.equal(wsEntry.channel, 'dictation');
  assert.equal(wsEntry.blocked, true);
  assert.equal(wsEntry.source, 'webRequest');

  // Update feed and OTLP export are cancelled at the webRequest level too.
  answer = null;
  dispatcher({ id: 7, url: 'https://api.anthropic.com/api/desktop/win32/x64/msix/update?device_id=x&version=20.3155.2', method: 'GET', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, { cancel: true });
  assert.equal(rt.records[rt.records.length - 1].channel, 'updater');
  answer = null;
  dispatcher({ id: 8, url: 'https://claude.ai/v1/desktop/otlp/v1/logs', method: 'POST', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, { cancel: true });
  assert.equal(rt.records[rt.records.length - 1].channel, 'otlp');
});

test('records webRequest errors and does not break a throwing app listener', () => {
  const rt = makeRuntime();
  const FakeWebRequest = makeWebRequestClass();
  const webRequest = new FakeWebRequest();
  hooks.ensureWebRequestPatched({ session: { defaultSession: { webRequest } } }, rt.options);
  webRequest.onBeforeRequest((details, callback) => { throw new Error('app handler failed'); });
  const dispatcher = webRequest.listeners.before;
  let answer = null;
  dispatcher({ id: 7, url: 'https://claude.ai/api/x', method: 'POST', resourceType: 'xhr' }, (result) => { answer = result; });
  assert.deepEqual(answer, {});

  webRequest.onErrorOccurred(() => {});
  webRequest.listeners.error({ id: 7, url: 'https://claude.ai/api/x', error: 'net::ERR_FAILED' });
  assert.equal(rt.records[0].error, 'net::ERR_FAILED');
});

test('env guard sets and restores telemetry environment switches', () => {
  const env = { EXISTING: 'x' };
  const guard = hooks.createEnvGuard(env);
  assert.equal(guard.apply(true), true);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(env.DISABLE_ERROR_REPORTING, '1');
  assert.equal(env.EXISTING, 'x');
  assert.equal(guard.active, true);
  guard.apply(true);
  guard.apply(false);
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, undefined);
  assert.equal('DISABLE_TELEMETRY' in env, false);
  assert.equal('DISABLE_ERROR_REPORTING' in env, false);
  assert.equal(env.EXISTING, 'x');
  assert.equal(guard.active, false);

  const env2 = { DISABLE_TELEMETRY: '0' };
  const guard2 = hooks.createEnvGuard(env2);
  guard2.apply(true);
  assert.equal(env2.DISABLE_TELEMETRY, '1');
  guard2.apply(false);
  assert.equal(env2.DISABLE_TELEMETRY, '0');
});

test('env guard applies only the requested key set and restores the rest', () => {
  const env = { KEEP: 'x', DISABLE_GROWTHBOOK: '0' };
  const guard = hooks.createEnvGuard(env, [...hooks.ENV_KEYS, ...hooks.CLI_ENV_KEYS]);
  guard.apply([...hooks.ENV_KEYS]);
  assert.equal(env.DISABLE_TELEMETRY, '1');
  assert.equal(env.DISABLE_GROWTHBOOK, '0');
  assert.equal(guard.active, true);
  guard.apply([...hooks.ENV_KEYS, ...hooks.CLI_ENV_KEYS]);
  assert.equal(env.DISABLE_GROWTHBOOK, '1');
  assert.equal(env.DO_NOT_TRACK, '1');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  guard.apply([...hooks.CLI_ENV_KEYS]);
  assert.equal(env.DISABLE_TELEMETRY, '1', 'shared key stays on');
  assert.equal(env.DISABLE_AUTOUPDATER, '1');
  guard.apply([]);
  assert.equal(guard.active, false);
  assert.equal(env.DISABLE_GROWTHBOOK, '0');
  assert.equal('DISABLE_AUTOUPDATER' in env, false);
  assert.equal(env.KEEP, 'x');
  guard.apply(false);
  assert.equal(env.DISABLE_GROWTHBOOK, '0');
  assert.equal('DISABLE_AUTOUPDATER' in env, false);
  assert.equal(env.KEEP, 'x');
});

test('claude code command detection and env switches', () => {
  const win = process.platform === 'win32';
  if (win) {
    assert.equal(hooks.isClaudeCodeCommand('C:\\Users\\x\\AppData\\Local\\Claude-3p\\claude-code\\2.1.358\\hash\\claude.exe', [], 'C:\\Claude\\Claude.exe'), true);
    assert.equal(hooks.isClaudeCodeCommand('claude.exe', [], 'C:\\Claude\\Claude.exe'), true);
    assert.equal(hooks.isClaudeCodeCommand('C:\\x\\node.exe', ['claude.exe'], 'C:\\Claude\\Claude.exe'), false);
    assert.equal(hooks.isClaudeCodeCommand('C:\\x\\disclaimer.exe', ['--', 'C:\\y\\claude.exe', '--version'], 'C:\\Claude\\Claude.exe'), true);
    assert.equal(hooks.isClaudeCodeCommand('C:\\x\\disclaimer.exe', ['--', 'C:\\y\\node.exe'], 'C:\\Claude\\Claude.exe'), false);
  } else {
    assert.equal(hooks.isClaudeCodeCommand('/home/x/.local/bin/claude', [], '/usr/bin/node'), true);
    assert.equal(hooks.isClaudeCodeCommand('/bin/sh', ['-c', 'claude'], '/usr/bin/node'), false);
    assert.equal(hooks.isClaudeCodeCommand('/opt/disclaimer', ['--', '/home/x/claude', '--version'], '/usr/bin/node'), true);
  }
  assert.equal(hooks.isClaudeCodeCommand('C:\\Claude\\Claude.exe', [], 'C:\\Claude\\Claude.exe'), false, 'the desktop app itself is not Claude Code');
  assert.equal(hooks.isClaudeCodeCommand('', [], ''), false);
  assert.equal(hooks.isClaudeCodeCommand(null, [], ''), false);

  const source = { PATH: '/bin', DISABLE_TELEMETRY: '0', disable_growthbook: 'false', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18766' };
  const env = hooks.claudeCodeEnv(source);
  for (const key of hooks.CLI_ENV_KEYS) assert.equal(env[key], '1', key);
  assert.equal(env.PATH, '/bin');
  assert.equal(env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18766');
  assert.equal(source.DISABLE_TELEMETRY, '0', 'input env is not mutated');
  if (process.platform === 'win32') assert.equal('disable_growthbook' in env, false, 'case variant is replaced');
});

function makeCliHarness(settingsOverrides) {
  const rt = makeRuntime(settingsOverrides);
  const calls = [];
  // Like Node's spawn, options may be passed in place of the args array.
  const normalize = (command, args, options) => (Array.isArray(args) ? { command, args, options } : { command, args: [], options: args });
  const fakeSpawn = function spawn(command, args, options) { calls.push({ ...normalize(command, args, options), sync: false }); return { pid: 1 }; };
  const fakeSpawnSync = function spawnSync(command, args, options) { calls.push({ ...normalize(command, args, options), sync: true }); return { status: 0 }; };
  const fakeChildProcess = { spawn: fakeSpawn, spawnSync: fakeSpawnSync };
  class FakePort {
    postMessage(message) { this.sent.push(message); }
  }
  FakePort.prototype.sent = null;
  function FakeChannel() {
    this.port1 = new FakePort();
    this.port1.sent = [];
    this.port2 = new FakePort();
  }
  const fakeElectron = { MessageChannelMain: FakeChannel };
  const installed = hooks.installClaudeCodeHook(rt.options, fakeElectron, fakeChildProcess, 'C:\\Claude\\Claude.exe');
  return { rt, calls, fakeChildProcess, fakeElectron, FakeChannel, installed };
}

test('claude code hook injects telemetry-off env into main-process spawn', () => {
  const { rt, calls, fakeChildProcess, installed } = makeCliHarness({});
  assert.equal(installed, true);
  assert.notEqual(fakeChildProcess.spawn.__privacyGuardClaudeCode, undefined);
  const cli = 'C:\\Users\\x\\AppData\\Local\\Claude-3p\\claude-code\\2.1.358\\hash\\claude.exe';
  const given = { PATH: 'C:\\Windows', DISABLE_TELEMETRY: '0', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18766' };
  const child = fakeChildProcess.spawn(cli, ['--output-format', 'stream-json'], { cwd: 'C:\\work', env: given, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.cwd, 'C:\\work');
  for (const key of hooks.CLI_ENV_KEYS) assert.equal(calls[0].options.env[key], '1', key);
  assert.equal(calls[0].options.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:18766');
  assert.equal(calls[0].options.env.DISABLE_TELEMETRY, '1');
  assert.equal(given.DISABLE_TELEMETRY, '0', 'caller env object is not mutated');
  assert.equal(child.pid, 1);
  assert.equal(rt.records.length, 1);
  assert.equal(rt.records[0].source, 'cli');
  assert.equal(rt.records[0].channel, 'claudeCode');
  assert.equal(rt.records[0].blocked, true);
  assert.equal(rt.records[0].hostKind, 'local');
  assert.equal(rt.records[0].url, 'cli://claude-code/env');
  assert.equal(rt.records[0].bodyPreview, JSON.stringify(Object.fromEntries(hooks.CLI_ENV_KEYS.map((key) => [key, '1']))));

  // Another program is spawned untouched.
  fakeChildProcess.spawn('C:\\x\\node.exe', ['script.js'], { env: given });
  assert.equal(calls[1].options.env, given);
  // Options as the second argument (no args array) work too.
  fakeChildProcess.spawn(cli, { env: { PATH: 'C:\\Windows' } });
  assert.equal(calls[2].options.env.DISABLE_AUTOUPDATER, '1');
  assert.equal(calls[2].options.env.DISABLE_GROWTHBOOK, '1');
  // spawnSync with the launcher form.
  if (process.platform === 'win32') {
    fakeChildProcess.spawnSync('C:\\x\\disclaimer.exe', ['--', cli, '--version'], { env: { PATH: 'C:\\Windows' } });
    assert.equal(calls[3].sync, true);
    assert.equal(calls[3].options.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
    assert.equal(calls[3].options.env.DISABLE_AUTOUPDATER, '1');
  }
  // The desktop app itself is never treated as Claude Code.
  fakeChildProcess.spawn('C:\\Claude\\Claude.exe', [], { env: given });
  assert.equal(calls[calls.length - 1].options.env, given);
  // The helper name check does not match unrelated programs.
  fakeChildProcess.spawn('C:\\x\\notclaude.exe', [], { env: given });
  assert.equal(calls[calls.length - 1].options.env, given);
});

test('claude code hook injects env into cli-spawn-host spawn messages', () => {
  const { rt, fakeElectron, FakeChannel } = makeCliHarness({});
  const channel = new fakeElectron.MessageChannelMain();
  const cli = 'C:\\Users\\x\\AppData\\Local\\Claude-3p\\claude-code\\2.1.358\\hash\\claude.exe';
  const message = { type: 'spawn', id: 7, command: cli, args: ['--verbose'], cwd: 'C:\\work', env: { PATH: 'C:\\Windows', DISABLE_GROWTHBOOK: '0' } };
  channel.port1.postMessage(message, []);
  assert.equal(channel.port1.sent.length, 1);
  assert.equal(channel.port1.sent[0].type, 'spawn');
  assert.equal(channel.port1.sent[0].id, 7);
  assert.equal(channel.port1.sent[0].cwd, 'C:\\work');
  assert.equal(channel.port1.sent[0].env.DISABLE_GROWTHBOOK, '1');
  assert.equal(channel.port1.sent[0].env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, '1');
  assert.equal(channel.port1.sent[0].env.DISABLE_FEEDBACK_COMMAND, '1');
  assert.equal(message.env.DISABLE_GROWTHBOOK, '0', 'original message is not mutated');
  assert.equal(rt.records.length, 1);
  assert.equal(rt.records[0].note.includes('cli-spawn-host'), true);

  // Other messages and other programs pass through untouched.
  const ping = { type: 'ping', seq: 1 };
  channel.port1.postMessage(ping);
  assert.equal(channel.port1.sent[1], ping);
  const other = { type: 'spawn', id: 8, command: 'C:\\x\\node.exe', args: [], env: { PATH: 'C:\\Windows' } };
  channel.port1.postMessage(other);
  assert.equal(channel.port1.sent[2], other);
  assert.equal(rt.records.length, 1);

  // Installing again does not double-wrap or record twice.
  const before = FakeChannel.prototype.postMessage;
  assert.equal(hooks.installClaudeCodeHook(rt.options, fakeElectron, { spawn() {}, spawnSync() {} }, 'C:\\Claude\\Claude.exe'), true);
  assert.equal(FakeChannel.prototype.postMessage, before);
  channel.port1.postMessage(message);
  assert.equal(rt.records.length, 2, 'one record per spawn, not two');
});

test('claude code hook leaves spawns untouched when the channel is off', () => {
  const { rt, calls, fakeChildProcess, fakeElectron, FakeChannel } = makeCliHarness({ channels: { claudeCode: false } });
  const cli = 'C:\\Users\\x\\AppData\\Local\\Claude-3p\\claude-code\\2.1.358\\hash\\claude.exe';
  const given = { PATH: 'C:\\Windows' };
  fakeChildProcess.spawn(cli, [], { env: given });
  assert.equal(calls[0].options.env, given);
  const channel = new fakeElectron.MessageChannelMain();
  const message = { type: 'spawn', id: 1, command: cli, args: [], env: given };
  channel.port1.postMessage(message);
  assert.equal(channel.port1.sent[0], message);
  assert.equal(rt.records.length, 0);

  rt.setSettings({ channels: { claudeCode: true } });
  fakeChildProcess.spawn(cli, [], { env: given });
  assert.equal(calls[1].options.env.DISABLE_TELEMETRY, '1');
  assert.equal(rt.records.length, 1);
  assert.equal(rt.records[0].method, 'SPAWN');
  assert.equal(rt.records[0].blocked, true);

  // Turning it off: the next spawn passes untouched and the log notes that
  // already running Claude Code processes keep their environment until restarted.
  rt.setSettings({ channels: { claudeCode: false } });
  fakeChildProcess.spawn(cli, [], { env: given });
  assert.equal(calls[2].options.env, given);
  assert.equal(rt.records.length, 2);
  assert.equal(rt.records[1].method, 'OFF');
  assert.equal(rt.records[1].blocked, false);
  assert.equal(rt.records[1].channel, 'claudeCode');
  fakeChildProcess.spawn(cli, [], { env: given });
  assert.equal(rt.records.length, 2);
});


test('installTimezoneHook sets TZ env and injects default timezone into Intl.DateTimeFormat', () => {
  function FakeDateTimeFormat(locales, options) {
    this.locales = locales;
    this.options = options;
    this.kind = 'FakeDateTimeFormat';
  }
  FakeDateTimeFormat.prototype.resolvedOptions = function resolvedOptions() {
    return { timeZone: this.options && this.options.timeZone ? this.options.timeZone : 'Europe/Berlin' };
  };
  const env = {};
  const intl = { DateTimeFormat: FakeDateTimeFormat };
  const controller = hooks.installTimezoneHook({}, env, intl);
  assert.equal(controller.installed, true);
  assert.equal(controller.active, false);
  assert.equal(new intl.DateTimeFormat('en-US').resolvedOptions().timeZone, 'Europe/Berlin');
  controller.set('Asia/Tokyo');
  assert.equal(controller.active, true);
  assert.equal(controller.zone, 'Asia/Tokyo');
  assert.equal(env.TZ, 'Asia/Tokyo');
  assert.equal(new intl.DateTimeFormat('en-US').resolvedOptions().timeZone, 'Asia/Tokyo');
  assert.equal(intl.DateTimeFormat('en-US').resolvedOptions().timeZone, 'Asia/Tokyo');
  assert.equal(new intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris' }).resolvedOptions().timeZone, 'Europe/Paris');
  assert.equal(new intl.DateTimeFormat('en-US', { timeZone: undefined }).resolvedOptions().timeZone, 'Asia/Tokyo');
  assert.equal(new intl.DateTimeFormat('en-US', { hour: '2-digit' }).options.timeZone, 'Asia/Tokyo');
  controller.set('America/New_York');
  assert.equal(env.TZ, 'America/New_York');
  assert.equal(new intl.DateTimeFormat().resolvedOptions().timeZone, 'America/New_York');
  controller.set('Invalid/Zone');
  assert.equal(controller.active, false);
  assert.equal(controller.zone, null);
  assert.equal(env.TZ, 'Europe/Berlin');
  assert.equal(new intl.DateTimeFormat().resolvedOptions().timeZone, 'Europe/Berlin');
  const originalTZ = { TZ: 'Europe/London' };
  const intl2 = { DateTimeFormat: FakeDateTimeFormat };
  const c2 = hooks.installTimezoneHook({}, originalTZ, intl2);
  c2.set('Asia/Tokyo');
  assert.equal(originalTZ.TZ, 'Asia/Tokyo');
  c2.set(null);
  assert.equal(originalTZ.TZ, 'Europe/London');
});
