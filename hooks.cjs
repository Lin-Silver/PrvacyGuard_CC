'use strict';
// Runtime hooks of privacy-guard. They observe and, when a channel is blocked,
// stop traffic on Electron's main-process network paths:
//   - electron.net.fetch
//   - globalThis.fetch (Node's undici fetch)
//   - electron.net.request
//   - electron.net.WebSocket
//   - claude-native addon exports (Windows system proxy probe and registry
//     reads of machine/OS identifiers, disguised as the native binding)
//   - node:os exports (CPU model and hostname, disguised as the original functions)
//   - electron.crashReporter.start (native crash uploads)
//   - session.webRequest listeners (composed with Claude's own listeners)
//   - telemetry environment variables inherited by child processes
// With the deviceInfo channel on, allowed Claude requests also carry generic
// device headers and update checks replace device_id with a fake UUID.
// Everything is plain Node/Electron API, so tests can drive it with fakes.

const { EventEmitter } = require('node:events');
const { Writable } = require('node:stream');
const crypto = require('node:crypto');
const path = require('node:path');
const logic = require('./logic.cjs');

const MAX_CAPTURE_BYTES = 256 * 1024;
const ENV_KEYS = [
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'DISABLE_TELEMETRY',
  'DISABLE_ERROR_REPORTING',
];
// Switches Claude Code reads only as environment variables. The first group is
// on for any non-empty value (even "0"); the others need 1/true/yes/on.
const CLI_ENV_KEYS = [
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'DISABLE_TELEMETRY',
  'DO_NOT_TRACK',
  'DISABLE_ERROR_REPORTING',
  'DISABLE_GROWTHBOOK',
  'DISABLE_AUTOUPDATER',
  'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY',
  'DISABLE_FEEDBACK_COMMAND',
];
const CLAUDE_CODE_PROGRAM = process.platform === 'win32' ? /(?:^|[\\/])claude\.exe$/i : /(?:^|\/)claude$/;
const STATIC_RESOURCE_TYPES = new Set(['stylesheet', 'script', 'image', 'font', 'media', 'object', 'cspReport']);

function errorText(err) {
  try {
    if (err && typeof err.message === 'string' && err.message) return err.message;
    return String(err);
  } catch {
    return 'unknown error';
  }
}

function replaceMethod(target, name, fn) {
  if (!target) return false;
  try {
    target[name] = fn;
    if (target[name] === fn) return true;
  } catch { /* try defineProperty */ }
  try {
    Object.defineProperty(target, name, { value: fn, configurable: true, writable: true });
    return target[name] === fn;
  } catch {
    return false;
  }
}

function responseForChannel(channel) {
  if (channel === 'rum') return { status: 202, body: '' };
  // Event logging and Sentry/landfill both read a JSON body; 200 makes them
  // consider the envelope delivered so nothing is queued for retry.
  return { status: 200, body: '{}' };
}

function makeSyntheticResponse(channel) {
  const spec = responseForChannel(channel);
  if (!spec.body) return new Response(null, { status: spec.status });
  return new Response(spec.body, { status: spec.status, headers: { 'content-type': 'application/json' } });
}

// ---------------------------------------------------------- device info spoof

function uuidFromDigest(digest) {
  const hex = digest.toString('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-4' + hex.slice(13, 16) + '-'
    + variant + hex.slice(17, 20) + '-' + hex.slice(20, 32);
}

// Stable fake machine GUID and device id derived from a local seed (the app's
// ant-did install id), so the fake values look consistent across starts.
function deriveDeviceIdentity(seed) {
  const source = typeof seed === 'string' && seed ? seed : 'privacy-guard';
  return {
    fakeMachineGuid: uuidFromDigest(crypto.createHash('sha256').update('privacy-guard:machine-guid:' + source).digest()),
    fakeDeviceId: uuidFromDigest(crypto.createHash('sha256').update('privacy-guard:device-id:' + source).digest()),
  };
}

let fallbackDeviceIdentity = null;

function resolveDeviceIdentity(options) {
  const given = options && options.deviceIdentity;
  if (given && typeof given.fakeMachineGuid === 'string' && typeof given.fakeDeviceId === 'string') return given;
  if (!fallbackDeviceIdentity) fallbackDeviceIdentity = deriveDeviceIdentity('');
  return fallbackDeviceIdentity;
}

function resolveDeviceSpoof(options) {
  const identity = resolveDeviceIdentity(options);
  return {
    osVersion: logic.DEVICE_SPOOF.osVersion,
    memoryGb: logic.DEVICE_SPOOF.memoryGb,
    deviceClass: logic.DEVICE_SPOOF.deviceClass,
    deviceId: identity.fakeDeviceId,
    timezone: logic.normalizeTimezone(options && options.timezone),
  };
}

function isDeviceInfoBlocked(options) {
  try { return options.isBlocked('deviceInfo') === true; } catch { return true; }
}

function rebuildHeaders(original, pairs) {
  try {
    if (!Array.isArray(original) && original && typeof original.forEach === 'function'
      && typeof original.get === 'function' && typeof Headers === 'function') {
      const next = new Headers();
      for (const [name, value] of pairs) next.append(name, value);
      return next;
    }
  } catch { /* fall through */ }
  if (Array.isArray(original)) return pairs.map(([name, value]) => [name, value]);
  const out = {};
  for (const [name, value] of pairs) out[name] = value;
  return out;
}

// Rebuild a headers value with the identifying Anthropic headers replaced.
// Returns the original value untouched when none of them are present.
function scrubHeadersValue(headers, spoof) {
  const pairs = logic.headerPairs(headers);
  const changed = [];
  const out = [];
  for (const [name, value] of pairs) {
    const replacement = logic.deviceHeaderReplacement(name, spoof);
    if (replacement === undefined) { out.push([name, value]); continue; }
    changed.push(name);
    if (replacement !== null) out.push([name, replacement]);
  }
  if (!changed.length) return { headers, changed };
  return { headers: rebuildHeaders(headers, out), changed };
}

// Request objects keep mutable headers; scrub them in place so the body and
// signal are never touched.
function scrubRequestObjectHeaders(request, spoof) {
  const changed = [];
  if (!request || !request.headers) return changed;
  for (const [name] of logic.headerPairs(request.headers)) {
    const replacement = logic.deviceHeaderReplacement(name, spoof);
    if (replacement === undefined) continue;
    try {
      if (replacement === null) request.headers.delete(name);
      else request.headers.set(name, replacement);
      changed.push(name);
    } catch { /* leave that header alone */ }
  }
  return changed;
}

function fetchUrlReplacement(input, url) {
  if (typeof input === 'string') return url;
  if (isRequestLike(input)) {
    try { return new Request(url, input); } catch { /* body needs duplex */ }
    try {
      const init = { method: input.method, headers: input.headers, signal: input.signal };
      if (input.body !== null && input.body !== undefined) { init.body = input.body; init.duplex = 'half'; }
      return new Request(url, init);
    } catch { return url; }
  }
  try { return new URL(url); } catch { return url; }
}

// ------------------------------------------------------------------- fetch

function isRequestLike(value) {
  return !!(value && typeof value === 'object' && typeof value.url === 'string'
    && typeof value.method === 'string' && value.headers !== undefined);
}

function headerValue(headers, name) {
  try {
    const pairs = logic.headerPairs(headers);
    const lower = name.toLowerCase();
    const found = pairs.find(([key]) => key.toLowerCase() === lower);
    return found ? found[1] : null;
  } catch {
    return null;
  }
}

function looksTextual(contentType) {
  if (!contentType) return true;
  const type = contentType.toLowerCase();
  return type.includes('json') || type.startsWith('text/') || type.includes('xml')
    || type.includes('x-www-form-urlencoded') || type.includes('javascript');
}

function classifyBody(body) {
  if (body === undefined || body === null) return { kind: 'none' };
  if (typeof body === 'string') return { kind: 'text', text: body, size: Buffer.byteLength(body) };
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
    const text = body.toString();
    return { kind: 'text', text, size: Buffer.byteLength(text) };
  }
  if (Buffer.isBuffer(body)) return { kind: 'binary', buffer: body, size: body.length };
  if (ArrayBuffer.isView(body)) {
    const buffer = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    return { kind: 'binary', buffer, size: buffer.length };
  }
  if (body instanceof ArrayBuffer) {
    const buffer = Buffer.from(body);
    return { kind: 'binary', buffer, size: buffer.length };
  }
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
    return { kind: 'stream', stream: body };
  }
  if (typeof Blob !== 'undefined' && body instanceof Blob) return { kind: 'blob', blob: body, size: body.size, type: body.type };
  if (typeof FormData !== 'undefined' && body instanceof FormData) return { kind: 'form' };
  return { kind: 'other' };
}

function describeFetchArgs(input, init) {
  let url = null;
  let method = 'GET';
  let headers = null;
  let request = null;
  if (typeof input === 'string') url = input;
  else if (input && typeof input === 'object' && typeof input.href === 'string' && typeof input.protocol === 'string') url = input.href;
  else if (isRequestLike(input)) { url = input.url; method = input.method; headers = input.headers; request = input; }
  if (!url) return null;
  const opts = init && typeof init === 'object' ? init : null;
  if (opts) {
    if (opts.method) method = String(opts.method);
    if (opts.headers !== undefined) headers = opts.headers;
  }
  method = method.toUpperCase();
  let body = { kind: 'none' };
  if (opts && opts.body !== undefined && opts.body !== null) body = classifyBody(opts.body);
  else if (request && method !== 'GET' && method !== 'HEAD' && request.body !== null && request.body !== undefined) {
    body = { kind: 'request', request };
  }
  return { url, method, headers, body, request, init: opts };
}

async function readStreamPreview(stream) {
  const reader = stream.getReader();
  const chunks = [];
  let captured = 0;
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      bytes += value.byteLength;
      if (captured < MAX_CAPTURE_BYTES) {
        const part = Buffer.from(value.buffer, value.byteOffset, Math.min(value.byteLength, MAX_CAPTURE_BYTES - captured));
        chunks.push(Buffer.from(part));
        captured += part.length;
      }
      if (captured >= MAX_CAPTURE_BYTES) break;
    }
  } catch { /* preview only */ }
  try { await reader.cancel(); } catch { /* already closed */ }
  return { preview: chunks.length ? logic.previewText(Buffer.concat(chunks).toString('utf8')) : '', bytes };
}

async function bodyPreview(desc) {
  const body = desc.body;
  if (!body || body.kind === 'none') return { preview: '', bytes: 0 };
  if (body.kind === 'text') return { preview: logic.previewText(body.text), bytes: body.size };
  if (body.kind === 'binary') return { preview: logic.previewText(body.buffer.subarray(0, MAX_CAPTURE_BYTES).toString('utf8')), bytes: body.size };
  if (body.kind === 'form') return { preview: '[FormData]', bytes: 0 };
  if (body.kind === 'other') return { preview: '', bytes: 0 };
  if (body.kind === 'blob') {
    const contentType = body.type || headerValue(desc.headers, 'content-type') || '';
    if (!looksTextual(contentType) || body.size > MAX_CAPTURE_BYTES) {
      return { preview: '[binary body: ' + body.size + ' bytes]', bytes: body.size };
    }
    try {
      const text = await body.blob.text();
      return { preview: logic.previewText(text), bytes: body.size };
    } catch {
      return { preview: '', bytes: body.size };
    }
  }
  if (body.kind === 'request') {
    const contentType = headerValue(desc.headers, 'content-type') || '';
    const length = Number(headerValue(desc.headers, 'content-length'));
    if (!looksTextual(contentType) || (Number.isFinite(length) && length > MAX_CAPTURE_BYTES)) {
      return { preview: '', bytes: Number.isFinite(length) ? length : 0 };
    }
    try {
      const clone = body.request.clone();
      const buffer = Buffer.from(await clone.arrayBuffer());
      return { preview: logic.previewText(buffer.subarray(0, MAX_CAPTURE_BYTES).toString('utf8')), bytes: buffer.length };
    } catch {
      return { preview: '', bytes: Number.isFinite(length) ? length : 0 };
    }
  }
  if (body.kind === 'stream') {
    const contentType = headerValue(desc.headers, 'content-type');
    const length = Number(headerValue(desc.headers, 'content-length'));
    if (!looksTextual(contentType) || (Number.isFinite(length) && length > MAX_CAPTURE_BYTES)) {
      return { preview: '', bytes: Number.isFinite(length) ? length : 0 };
    }
    return readStreamPreview(body.stream);
  }
  return { preview: '', bytes: 0 };
}

function installFetchHook(net, options, sourceName) {
  if (!net || typeof net.fetch !== 'function') return false;
  const original = net.fetch;
  const source = sourceName || 'fetch';
  if (original.__privacyGuardWrapped) return true;
  const wrapped = async function privacyGuardFetch(input, init) {
    const args = Array.prototype.slice.call(arguments);
    let desc = null;
    try { desc = describeFetchArgs(input, init); } catch { desc = null; }
    if (!desc) return original.apply(this, args);
    let verdict = null;
    try { verdict = options.decide(desc.url); } catch { verdict = null; }
    if (!verdict || (!verdict.block && !verdict.observe)) return original.apply(this, args);

    const notes = [];
    let recordHeaders = desc.headers;
    if (!verdict.block && isDeviceInfoBlocked(options)) {
      const spoof = resolveDeviceSpoof(options);
      if (verdict.channel === 'updater') {
        const neutral = logic.neutralizeUpdaterUrl(desc.url, spoof.deviceId);
        if (neutral) {
          args[0] = fetchUrlReplacement(input, neutral);
          desc = { ...desc, url: neutral };
          verdict = { ...verdict, url: neutral };
          notes.push('updater query scrubbed: device_id -> fake UUID, os_version -> ' + logic.DEVICE_SPOOF.osVersion);
        }
      }
      if (verdict.claudeHost) {
        let changed = [];
        if (desc.init && desc.init.headers !== undefined) {
          const scrubbed = scrubHeadersValue(desc.init.headers, spoof);
          if (scrubbed.changed.length) {
            args[1] = { ...desc.init, headers: scrubbed.headers };
            desc = { ...desc, init: args[1], headers: scrubbed.headers };
            recordHeaders = scrubbed.headers;
            changed = scrubbed.changed;
          }
        } else if (desc.request && desc.request.headers) {
          changed = scrubRequestObjectHeaders(desc.request, spoof);
          recordHeaders = desc.request.headers;
        }
        if (changed.length) notes.push('device-info headers replaced with generic values: ' + changed.join(', '));
      }
    }

    const entry = options.record({
      source: source,
      method: desc.method,
      url: verdict.url,
      host: verdict.host,
      path: verdict.pathname,
      channel: verdict.channel,
      hostKind: verdict.claudeHost ? 'claude' : 'telemetry',
      blocked: verdict.block,
      status: null,
      bytes: 0,
      responseBytes: 0,
      headers: logic.sanitizeHeaders(recordHeaders),
      bodyPreview: '',
      error: '',
      note: verdict.block ? 'blocked locally; no request was sent' : notes.join('; '),
    });

    if (verdict.block) {
      try { bodyPreview(desc).then(({ preview, bytes }) => { entry.bodyPreview = preview; entry.bytes = bytes; }, () => {}); } catch { /* preview only */ }
      return makeSyntheticResponse(verdict.channel);
    }

    // Keep the original body intact. A web stream is teed so one branch can be
    // read for the preview while the other still reaches the original fetch.
    if (desc.body && desc.body.kind === 'stream' && desc.init && typeof desc.body.stream.tee === 'function') {
      try {
        const contentType = headerValue(desc.headers, 'content-type');
        const length = Number(headerValue(desc.headers, 'content-length'));
        if (looksTextual(contentType) && !(Number.isFinite(length) && length > MAX_CAPTURE_BYTES)) {
          const [keep, peep] = desc.body.stream.tee();
          args[1] = { ...desc.init, body: keep };
          readStreamPreview(peep).then(({ preview, bytes }) => { entry.bodyPreview = preview; entry.bytes = bytes; }, () => {});
        }
      } catch { /* use the original arguments */ }
    } else {
      try { bodyPreview(desc).then(({ preview, bytes }) => { entry.bodyPreview = preview; entry.bytes = bytes; }, () => {}); } catch { /* preview only */ }
    }

    try {
      const response = await original.apply(this, args);
      if (response && typeof response.status === 'number') entry.status = response.status;
      try {
        const length = response && response.headers && typeof response.headers.get === 'function'
          ? Number(response.headers.get('content-length')) : NaN;
        if (Number.isFinite(length)) entry.responseBytes = length;
      } catch { /* optional */ }
      return response;
    } catch (err) {
      entry.error = errorText(err);
      throw err;
    }
  };
  wrapped.__privacyGuardWrapped = true;
  return replaceMethod(net, 'fetch', wrapped);
}

// Main-process code that calls the global fetch() (Node's undici) instead of
// electron.net.fetch must not slip past the same rules. Utility/child
// processes run outside this JS context and are covered by the env guard only.
function installGlobalFetchHook(options, target) {
  const root = target || (typeof globalThis !== 'undefined' ? globalThis : null);
  if (!root || typeof root.fetch !== 'function') return false;
  return installFetchHook(root, options, 'nodeFetch');
}

// ---------------------------------------------------------------- net.request

function describeRequestArgs(first) {
  if (typeof first === 'string') return { url: first, method: 'GET', headers: null };
  if (!first || typeof first !== 'object') return null;
  const method = String(first.method || 'GET').toUpperCase();
  const headers = first.headers || null;
  if (typeof first.url === 'string') {
    try { return { url: new URL(first.url).href, method, headers }; } catch { /* build below */ }
  }
  let protocol = first.protocol ? String(first.protocol) : 'https:';
  if (!protocol.endsWith(':')) protocol += ':';
  const host = first.hostname || first.host || 'localhost';
  const port = first.port ? ':' + first.port : '';
  let pathPart = first.path !== undefined ? String(first.path) : '/';
  if (!pathPart.startsWith('/')) pathPart = '/' + pathPart;
  return { url: protocol + '//' + host + port + pathPart, method, headers };
}

function makeFakeIncomingMessage(spec) {
  const res = new EventEmitter();
  res.statusCode = spec.status;
  res.statusMessage = spec.status === 202 ? 'Accepted' : 'OK';
  res.headers = { 'content-type': 'application/json' };
  res.rawHeaders = ['content-type', 'application/json'];
  res.httpVersion = '1.1';
  res.httpVersionMajor = 1;
  res.httpVersionMinor = 1;
  res.setEncoding = () => {};
  res.resume = () => {};
  res.pause = () => {};
  res.destroy = () => {};
  res._deliver = () => {
    setImmediate(() => {
      try {
        if (spec.body) res.emit('data', Buffer.from(spec.body));
        res.emit('end');
        res.emit('close');
      } catch { /* listener failed */ }
    });
  };
  return res;
}

function makeBlockedRequest(verdict, meta, options) {
  const spec = responseForChannel(verdict.channel);
  const entry = options.record({
    source: 'request',
    method: meta.method,
    url: verdict.url,
    host: verdict.host,
    path: verdict.pathname,
    channel: verdict.channel,
    hostKind: verdict.claudeHost ? 'claude' : 'telemetry',
    blocked: true,
    status: null,
    bytes: 0,
    responseBytes: spec.body ? Buffer.byteLength(spec.body) : 0,
    headers: logic.sanitizeHeaders(meta.headers),
    bodyPreview: '',
    error: '',
    note: 'blocked locally; no request was sent',
  });
  let chunks = [];
  let captured = 0;
  let uploadBytes = 0;
  const headerStore = new Map();

  class BlockedRequest extends Writable {
    constructor() {
      super();
      this.method = meta.method;
      this._finished = false;
    }
    _write(chunk, encoding, callback) {
      try {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' && Buffer.isEncoding(encoding) ? encoding : 'utf8');
        uploadBytes += buf.length;
        if (captured < MAX_CAPTURE_BYTES) {
          const part = Buffer.from(buf.subarray(0, MAX_CAPTURE_BYTES - captured));
          chunks.push(part);
          captured += part.length;
        }
      } catch { /* size accounting only */ }
      callback();
    }
    _final(callback) {
      this._finished = true;
      try {
        entry.bytes = uploadBytes;
        entry.bodyPreview = logic.previewText(Buffer.concat(chunks).toString('utf8'));
        if (headerStore.size) entry.headers = logic.sanitizeHeaders(headerStore);
        chunks = [];
      } catch { /* preview only */ }
      entry.status = spec.status;
      setImmediate(() => {
        try {
          if (!this.destroyed) {
            const res = makeFakeIncomingMessage(spec);
            this.emit('response', res);
            res._deliver();
          }
        } catch { /* listener failed */ }
        callback();
      });
    }
    _destroy(err, callback) { callback(err); }
    setHeader(name, value) { headerStore.set(String(name), value); return this; }
    getHeader(name) { return headerStore.get(String(name)); }
    removeHeader(name) { headerStore.delete(String(name)); }
    getHeaders() { return Object.fromEntries(headerStore); }
    abort() {
      try {
        if (!this._finished) this.emit('abort');
        this.destroy();
      } catch { /* already gone */ }
      return this;
    }
    setTimeout() { return this; }
    followRedirect() {}
    setProxy() {}
    getUploadProgress() {
      return { started: uploadBytes > 0 || this._finished, current: uploadBytes, total: uploadBytes };
    }
  }
  const request = new BlockedRequest();
  return request;
}

function observeRequest(original, thisArg, args, verdict, meta, options, deviceScrub) {
  const request = original.apply(thisArg, args);
  const scrubNote = () => {
    if (!deviceScrub) return '';
    const parts = [];
    if (deviceScrub.notes && deviceScrub.notes.length) parts.push(...deviceScrub.notes);
    if (deviceScrub.replaced && deviceScrub.replaced.length) {
      parts.push('device-info headers replaced with generic values: ' + deviceScrub.replaced.join(', '));
    }
    return parts.join('; ');
  };
  const entry = options.record({
    source: 'request',
    method: meta.method,
    url: verdict.url,
    host: verdict.host,
    path: verdict.pathname,
    channel: verdict.channel,
    hostKind: verdict.claudeHost ? 'claude' : 'telemetry',
    blocked: false,
    status: null,
    bytes: 0,
    responseBytes: 0,
    headers: logic.sanitizeHeaders(meta.headers),
    bodyPreview: '',
    error: '',
    note: scrubNote(),
  });
  if (!request || typeof request !== 'object') return request;
  try {
    const headerStore = new Map();
    for (const [name, value] of logic.headerPairs(meta.headers)) headerStore.set(name, value);
    const chunks = [];
    let captured = 0;
    let total = 0;
    let finalized = false;
    const capture = (chunk, encoding) => {
      if (chunk === undefined || chunk === null) return;
      let buf;
      if (typeof chunk === 'string') buf = Buffer.from(chunk, typeof encoding === 'string' && Buffer.isEncoding(encoding) ? encoding : 'utf8');
      else if (Buffer.isBuffer(chunk)) buf = chunk;
      else if (ArrayBuffer.isView(chunk)) buf = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      else return;
      total += buf.length;
      if (captured < MAX_CAPTURE_BYTES) {
        const part = Buffer.from(buf.subarray(0, MAX_CAPTURE_BYTES - captured));
        chunks.push(part);
        captured += part.length;
      }
    };
    const finalize = () => {
      entry.bytes = total;
      if (!finalized) {
        finalized = true;
        entry.bodyPreview = logic.previewText(Buffer.concat(chunks).toString('utf8'));
      }
      if (headerStore.size) entry.headers = logic.sanitizeHeaders(headerStore);
      if (deviceScrub) entry.note = scrubNote();
    };
    try {
      if (typeof request.setHeader === 'function') {
        const originalSetHeader = request.setHeader;
        request.setHeader = function privacyGuardSetHeader(name, value) {
          let nextValue = value;
          if (deviceScrub && deviceScrub.spoof) {
            const replacement = logic.deviceHeaderReplacement(String(name), deviceScrub.spoof);
            if (replacement !== undefined) {
              if (replacement === null) {
                headerStore.delete(String(name));
                return this;
              }
              nextValue = replacement;
              const label = String(name);
              if (deviceScrub.replaced && !deviceScrub.replaced.includes(label)) deviceScrub.replaced.push(label);
            }
          }
          headerStore.set(String(name), nextValue);
          const callArgs = Array.prototype.slice.call(arguments);
          callArgs[1] = nextValue;
          return originalSetHeader.apply(this, callArgs);
        };
      }
    } catch { /* observation only */ }
    try {
      if (typeof request.write === 'function') {
        const originalWrite = request.write;
        request.write = function privacyGuardWrite(chunk, encoding) {
          try { capture(chunk, encoding); } catch { /* capture only */ }
          return originalWrite.apply(this, arguments);
        };
      }
    } catch { /* observation only */ }
    try {
      if (typeof request.end === 'function') {
        const originalEnd = request.end;
        request.end = function privacyGuardEnd(chunk, encoding) {
          try {
            if (typeof chunk !== 'function') capture(chunk, encoding);
            finalize();
          } catch { /* capture only */ }
          return originalEnd.apply(this, arguments);
        };
      }
    } catch { /* observation only */ }
    if (typeof request.on === 'function') {
      request.on('response', (response) => {
        try {
          if (response && typeof response.statusCode === 'number') entry.status = response.statusCode;
          const length = response && response.headers
            ? (response.headers['content-length'] !== undefined ? response.headers['content-length'] : response.headers['Content-Length'])
            : undefined;
          if (length !== undefined && Number.isFinite(Number(length))) entry.responseBytes = Number(length);
          finalize();
        } catch { /* status only */ }
      });
      request.on('error', (err) => { try { entry.error = errorText(err); } catch { /* status only */ } });
      request.on('finish', () => { try { finalize(); } catch { /* capture only */ } });
    }
  } catch { /* observation must never break the request */ }
  return request;
}

function requestUrlReplacement(first, url) {
  if (typeof first === 'string') return url;
  if (first && typeof first === 'object') {
    if (typeof first.url === 'string') return { ...first, url };
    try {
      const parsed = new URL(url);
      if (typeof first.path === 'string') return { ...first, path: parsed.pathname + parsed.search };
    } catch { /* fall through */ }
  }
  return url;
}

function installRequestHook(net, options) {
  if (!net || typeof net.request !== 'function') return false;
  const original = net.request;
  if (original.__privacyGuardWrapped) return true;
  const wrapped = function privacyGuardRequest(first) {
    const args = Array.prototype.slice.call(arguments);
    let meta = null;
    try { meta = describeRequestArgs(first); } catch { meta = null; }
    if (!meta) return original.apply(this, args);
    let verdict = null;
    try { verdict = options.decide(meta.url); } catch { verdict = null; }
    if (!verdict || (!verdict.block && !verdict.observe)) return original.apply(this, args);
    if (verdict.block) {
      try { return makeBlockedRequest(verdict, meta, options); } catch { return original.apply(this, args); }
    }
    let deviceScrub = null;
    try {
      if (isDeviceInfoBlocked(options)) {
        const notes = [];
        const spoof = resolveDeviceSpoof(options);
        const replaced = [];
        if (verdict.channel === 'updater') {
          const neutral = logic.neutralizeUpdaterUrl(meta.url, spoof.deviceId);
          if (neutral) {
            args[0] = requestUrlReplacement(first, neutral);
            meta.url = neutral;
            verdict = { ...verdict, url: neutral };
            notes.push('updater query scrubbed: device_id -> fake UUID, os_version -> ' + logic.DEVICE_SPOOF.osVersion);
          }
        }
        if (verdict.claudeHost && meta.headers) {
          const scrubbed = scrubHeadersValue(meta.headers, spoof);
          if (scrubbed.changed.length) {
            meta.headers = scrubbed.headers;
            const base = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? args[0] : first;
            args[0] = { ...base, headers: scrubbed.headers };
            for (const name of scrubbed.changed) replaced.push(name);
          }
        }
        if (verdict.claudeHost || notes.length || replaced.length) {
          deviceScrub = { spoof: verdict.claudeHost ? spoof : null, notes, replaced };
        }
      }
    } catch { deviceScrub = null; }
    return observeRequest(original, this, args, verdict, meta, options, deviceScrub);
  };
  wrapped.__privacyGuardWrapped = true;
  return replaceMethod(net, 'request', wrapped);
}

// ------------------------------------------------------------- net.WebSocket

// Minimal stand-in for a blocked WebSocket: never opens a connection, reports
// an error and then a close event on the next tick so callers settle cleanly.
class BlockedWebSocket {
  constructor(verdict) {
    this.url = verdict.url;
    this.readyState = 3;
    this.bufferedAmount = 0;
    this.protocol = '';
    this.extensions = '';
    this.binaryType = 'nodebuffer';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    this._listeners = new Map();
    if (typeof setImmediate === 'function') {
      setImmediate(() => {
        const message = 'blocked by Privacy Guard: ' + (verdict.channel || 'outbound channel');
        this._emit('error', { type: 'error', message, error: new Error(message) });
        this._emit('close', { type: 'close', code: 1006, reason: 'blocked by Privacy Guard', wasClean: false });
      });
    }
  }
  addEventListener(type, listener) {
    if (typeof listener !== 'function' && !(listener && typeof listener.handleEvent === 'function')) return;
    let set = this._listeners.get(type);
    if (!set) { set = new Set(); this._listeners.set(type, set); }
    set.add(listener);
  }
  removeEventListener(type, listener) {
    const set = this._listeners.get(type);
    if (set) set.delete(listener);
  }
  dispatchEvent(event) {
    if (event && event.type) this._emit(event.type, event);
    return true;
  }
  _emit(type, event) {
    const handler = this['on' + type];
    if (typeof handler === 'function') { try { handler.call(this, event); } catch { /* listener failed */ } }
    const set = this._listeners.get(type);
    if (set) {
      for (const listener of [...set]) {
        try {
          if (typeof listener === 'function') listener.call(this, event);
          else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(event);
        } catch { /* listener failed */ }
      }
    }
  }
  send() { /* closed: nothing is sent */ }
  close() { this.readyState = 3; }
}

function installWebSocketHook(net, options) {
  if (!net || typeof net.WebSocket !== 'function') return false;
  const Original = net.WebSocket;
  if (Original.__privacyGuardWrapped) return true;
  function PrivacyGuardWebSocket(url, ...rest) {
    let verdict = null;
    try { verdict = options.decide(String(url)); } catch { verdict = null; }
    if (!verdict || !verdict.block) return new Original(url, ...rest);
    let headers = null;
    const optionsArg = rest[0];
    if (optionsArg && typeof optionsArg === 'object' && !Array.isArray(optionsArg) && optionsArg.headers) headers = optionsArg.headers;
    try {
      options.record({
        source: 'websocket',
        method: 'WS',
        url: verdict.url,
        host: verdict.host,
        path: verdict.pathname,
        channel: verdict.channel,
        hostKind: verdict.claudeHost ? 'claude' : 'telemetry',
        blocked: true,
        status: null,
        bytes: 0,
        responseBytes: 0,
        headers: logic.sanitizeHeaders(headers),
        bodyPreview: '',
        error: '',
        note: 'blocked locally; no WebSocket connection was opened',
      });
    } catch { /* logging only */ }
    return new BlockedWebSocket(verdict);
  }
  PrivacyGuardWebSocket.__privacyGuardWrapped = true;
  try { Object.setPrototypeOf(PrivacyGuardWebSocket, Original); } catch { /* optional */ }
  try { PrivacyGuardWebSocket.prototype = Original.prototype; } catch { /* optional */ }
  return replaceMethod(net, 'WebSocket', PrivacyGuardWebSocket);
}

// ------------------------------------------------------------ native proxy probe

const NATIVE_PROXY_NAMES = ['readWindowsProxySetting', 'read_windows_proxy_setting'];
// What the wrapped probe resolves to while blocked: the same plain object the
// addon builds when no proxy is configured (same keys, order, descriptors and
// boolean types), so readLaunchProxySetting() maps it to "none".
const NO_PROXY_RESULT = Object.freeze({ autoDetect: false, pacAddress: false, fixed: false });
const PROXY_WRAPPED_TARGETS = new WeakSet();
const PROXY_WRAPPED_FUNCTIONS = new WeakSet();
const PROXY_DISGUISED_PROXIES = new WeakSet();
const PROXY_SOURCE_TEXT = new WeakMap();
let proxyToStringProxy = null;
let proxyIsProxyPatched = false;

// Claude never inspects the wrapper, but keep the remaining observable traces
// identical to the native binding too: Function.prototype.toString.call(fn)
// must return the binding's own "[native code]" text, fn.toString must be
// Function.prototype.toString itself, and util.types.isProxy(fn) must be
// false. Both patches delegate everything except the wrapped probe.
function installNativeProxyDisguise(wrapped, original) {
  if (!proxyToStringProxy) {
    const originalToString = Function.prototype.toString;
    try { PROXY_SOURCE_TEXT.set(wrapped, Reflect.apply(originalToString, original, [])); } catch { /* optional */ }
    const proxied = new Proxy(originalToString, {
      apply(fn, thisArg, args) {
        if (thisArg !== null && (typeof thisArg === 'object' || typeof thisArg === 'function')) {
          const text = PROXY_SOURCE_TEXT.get(thisArg);
          if (text !== undefined) return text;
        }
        if (thisArg === proxied) return Reflect.apply(fn, originalToString, args);
        return Reflect.apply(fn, thisArg, args);
      },
    });
    try {
      Object.defineProperty(Function.prototype, 'toString', {
        value: proxied,
        writable: true,
        enumerable: false,
        configurable: true,
      });
      if (Function.prototype.toString === proxied) {
        proxyToStringProxy = proxied;
        PROXY_DISGUISED_PROXIES.add(proxied);
      }
    } catch { /* best effort */ }
  } else {
    try { PROXY_SOURCE_TEXT.set(wrapped, Reflect.apply(Function.prototype.toString, original, [])); } catch { /* optional */ }
  }
  if (!proxyIsProxyPatched) {
    try {
      const types = require('node:util').types;
      if (types && typeof types.isProxy === 'function') {
        const originalIsProxy = types.isProxy;
        const patched = new Proxy(originalIsProxy, {
          apply(fn, thisArg, args) {
            if (args.length && PROXY_DISGUISED_PROXIES.has(args[0])) return false;
            return Reflect.apply(fn, thisArg, args);
          },
        });
        PROXY_DISGUISED_PROXIES.add(patched);
        types.isProxy = patched;
        if (types.isProxy === patched) proxyIsProxyPatched = true;
      }
    } catch { /* best effort */ }
  }
}

function wrapNativeProxyTarget(target, options) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return false;
  try { if (PROXY_WRAPPED_TARGETS.has(target)) return true; } catch { /* check below */ }
  let wrappedAny = false;
  for (const name of NATIVE_PROXY_NAMES) {
    let original;
    try { original = target[name]; } catch { continue; }
    if (typeof original !== 'function') continue;
    if (PROXY_WRAPPED_FUNCTIONS.has(original)) { wrappedAny = true; continue; }
    // A Proxy over the native binding keeps the export's identity metadata
    // (name, length, own properties, descriptor flags) and never adds marker
    // properties to the addon or the function.
    const wrapped = new Proxy(original, {
      apply(fn, thisArg, args) {
        let blocked = false;
        try { blocked = options.isBlocked('systemProxy'); } catch { blocked = true; }
        if (!blocked) return Reflect.apply(fn, thisArg, args);
        const returned = { autoDetect: NO_PROXY_RESULT.autoDetect, pacAddress: NO_PROXY_RESULT.pacAddress, fixed: NO_PROXY_RESULT.fixed };
        try {
          options.record({
            source: 'native',
            method: 'READ',
            url: 'native://claude-native/' + name,
            host: 'claude-native',
            path: '/' + name,
            channel: 'systemProxy',
            hostKind: 'local',
            blocked: true,
            status: null,
            bytes: 0,
            responseBytes: 0,
            headers: [],
            bodyPreview: JSON.stringify(returned),
            error: '',
            note: 'blocked locally; returned "no proxy detected" (autoDetect=false, pacAddress=false, fixed=false) without reading the Windows proxy configuration',
          });
        } catch { /* logging only */ }
        try { options.logOnce('systemProxy', 'blocked native ' + name + ' (returned no proxy detected: none)'); } catch { /* logging only */ }
        return Promise.resolve(returned);
      },
    });
    PROXY_WRAPPED_FUNCTIONS.add(wrapped);
    PROXY_DISGUISED_PROXIES.add(wrapped);
    installNativeProxyDisguise(wrapped, original);
    if (replaceMethod(target, name, wrapped)) wrappedAny = true;
  }
  if (wrappedAny) {
    try { PROXY_WRAPPED_TARGETS.add(target); } catch { /* optional */ }
  }
  return wrappedAny;
}

// ------------------------------------------------------- native registry spoof

const NATIVE_REGISTRY_NAMES = ['readRegistryValues', 'read_registry_values'];
const REGISTRY_WRAPPED_TARGETS = new WeakSet();

// Which readRegistryValues items to answer with spoofed values. Matches the
// addon's own semantics: hive must be HKLM or HKEY_LOCAL_MACHINE exactly,
// keyPath and valueName are case-insensitive, and the returned key keeps the
// caller's original casing.
function registrySpoofValue(item, machineGuid) {
  if (!item || typeof item !== 'object') return null;
  const { hive, keyPath, valueName } = item;
  if (typeof hive !== 'string' || typeof keyPath !== 'string' || typeof valueName !== 'string') return null;
  if (hive !== 'HKLM' && hive !== 'HKEY_LOCAL_MACHINE') return null;
  const key = keyPath.replace(/\\+/g, '\\').replace(/^\\+|\\+$/g, '').toLowerCase();
  const value = valueName.toLowerCase();
  if (key === 'software\\microsoft\\cryptography' && value === 'machineguid') {
    return { label: 'MachineGuid', value: machineGuid };
  }
  if (key === 'software\\microsoft\\windows nt\\currentversion') {
    switch (value) {
      case 'buildlabex': return { label: 'BuildLabEx', value: logic.DEVICE_SPOOF.buildLabEx };
      case 'ubr': return { label: 'UBR', value: logic.DEVICE_SPOOF.ubr };
      case 'editionid': return { label: 'EditionID', value: logic.DEVICE_SPOOF.editionId };
      case 'currentbuild':
      case 'currentbuildnumber': return { label: valueName, value: logic.DEVICE_SPOOF.currentBuild };
      case 'displayversion': return { label: 'DisplayVersion', value: logic.DEVICE_SPOOF.displayVersion };
      case 'productname': return { label: 'ProductName', value: logic.DEVICE_SPOOF.productName };
      case 'installationtype': return { label: 'InstallationType', value: logic.DEVICE_SPOOF.installationType };
      default: return null;
    }
  }
  return null;
}

function spoofRegistryValues(fn, thisArg, args, options, name) {
  const list = args[0];
  if (!Array.isArray(list)) return Reflect.apply(fn, thisArg, args);
  const identity = resolveDeviceIdentity(options);
  const out = new Array(list.length);
  const passIndexes = [];
  const passItems = [];
  const spoofed = [];
  const labels = [];
  for (let i = 0; i < list.length; i++) {
    const hit = registrySpoofValue(list[i], identity.fakeMachineGuid);
    if (!hit) {
      passIndexes.push(i);
      passItems.push(list[i]);
      continue;
    }
    const item = list[i];
    const result = { key: item.hive + '\\' + item.keyPath + '\\' + item.valueName, value: hit.value };
    out[i] = result;
    spoofed.push(result);
    if (!labels.includes(hit.label)) labels.push(hit.label);
  }
  let passed = null;
  if (passItems.length) {
    const nextArgs = args.slice();
    nextArgs[0] = passItems;
    passed = Reflect.apply(fn, thisArg, nextArgs);
    if (!Array.isArray(passed)) return passed;
  }
  if (spoofed.length) {
    try {
      options.record({
        source: 'native',
        method: 'READ',
        url: 'native://claude-native/' + name,
        host: 'claude-native',
        path: '/' + name,
        channel: 'deviceInfo',
        hostKind: 'local',
        blocked: true,
        status: null,
        bytes: 0,
        responseBytes: 0,
        headers: [],
        bodyPreview: JSON.stringify(spoofed),
        error: '',
        note: 'blocked locally; returned spoofed machine/OS identifiers without reading the real registry values (' + labels.join(', ') + ')',
      });
    } catch { /* logging only */ }
    try { options.logOnce('deviceInfo:registry', 'blocked native ' + name + ' (returned spoofed ' + labels.join(', ') + ')'); } catch { /* logging only */ }
  }
  for (let j = 0; j < passIndexes.length; j++) out[passIndexes[j]] = passed[j];
  return out;
}

function wrapNativeRegistryTarget(target, options) {
  if (!target || (typeof target !== 'object' && typeof target !== 'function')) return false;
  try { if (REGISTRY_WRAPPED_TARGETS.has(target)) return true; } catch { /* check below */ }
  let wrappedAny = false;
  for (const name of NATIVE_REGISTRY_NAMES) {
    let original;
    try { original = target[name]; } catch { continue; }
    if (typeof original !== 'function') continue;
    if (PROXY_WRAPPED_FUNCTIONS.has(original)) { wrappedAny = true; continue; }
    const wrapped = new Proxy(original, {
      apply(fn, thisArg, args) {
        let blocked = false;
        try { blocked = options.isBlocked('deviceInfo'); } catch { blocked = true; }
        if (!blocked) return Reflect.apply(fn, thisArg, args);
        return spoofRegistryValues(fn, thisArg, args, options, name);
      },
    });
    PROXY_WRAPPED_FUNCTIONS.add(wrapped);
    PROXY_DISGUISED_PROXIES.add(wrapped);
    installNativeProxyDisguise(wrapped, original);
    if (replaceMethod(target, name, wrapped)) wrappedAny = true;
  }
  if (wrappedAny) {
    try { REGISTRY_WRAPPED_TARGETS.add(target); } catch { /* optional */ }
  }
  return wrappedAny;
}

function wrapNativeRegistryAddon(addon, options) {
  if (!addon || (typeof addon !== 'object' && typeof addon !== 'function')) return false;
  if (wrapNativeRegistryTarget(addon, options)) return true;
  let proto = null;
  try { proto = Object.getPrototypeOf(addon); } catch { proto = null; }
  if (proto && proto !== Object.prototype) return wrapNativeRegistryTarget(proto, options);
  return false;
}

function wrapNativeProxyAddon(addon, options) {
  if (!addon || (typeof addon !== 'object' && typeof addon !== 'function')) return false;
  let wrappedAny = false;
  if (wrapNativeProxyTarget(addon, options)) wrappedAny = true;
  if (wrapNativeRegistryTarget(addon, options)) wrappedAny = true;
  if (wrappedAny) return true;
  let proto = null;
  try { proto = Object.getPrototypeOf(addon); } catch { proto = null; }
  if (proto && proto !== Object.prototype) {
    if (wrapNativeProxyTarget(proto, options)) wrappedAny = true;
    if (wrapNativeRegistryTarget(proto, options)) wrappedAny = true;
  }
  return wrappedAny;
}

function isNativeProxyRequest(request) {
  return request === '@ant/claude-native'
    || (typeof request === 'string'
      && (request.endsWith('claude-native-binding.node') || request.endsWith('@ant/claude-native/index.js')));
}

// The addon may already be loaded by another plugin (anti-check touches it for
// hardware keys), so wrap cached exports and chain a Module._load hook for
// later loads. The hook composes with existing loaders by calling the previous
// Module._load.
function installNativeProxyHook(options, ModuleImpl) {
  let Module = ModuleImpl;
  if (!Module) {
    try { Module = require('node:module'); } catch { return false; }
  }
  if (!Module) return false;
  let patched = false;
  try {
    const cache = Module._cache;
    if (cache && typeof cache === 'object') {
      for (const key of Object.keys(cache)) {
        if (!key.toLowerCase().includes('claude-native')) continue;
        try {
          if (wrapNativeProxyAddon(cache[key] && cache[key].exports, options)) patched = true;
        } catch { /* keep scanning */ }
      }
    }
  } catch { /* cache is optional */ }
  try {
    const current = Module._load;
    if (typeof current === 'function') {
      if (current.__privacyGuardProxyHook) {
        patched = true;
      } else {
        const previousLoad = current;
        const wrappedLoad = function privacyGuardNativeModuleLoad(request) {
          const result = previousLoad.apply(this, arguments);
          try {
            if (result && isNativeProxyRequest(request)) wrapNativeProxyAddon(result, options);
          } catch { /* never break module loading */ }
          return result;
        };
        wrappedLoad.__privacyGuardProxyHook = true;
        Module._load = wrappedLoad;
        patched = true;
      }
    }
  } catch { /* optional */ }
  return patched;
}

// ------------------------------------------------------------- node:os spoof

// CPU model and hostname come from node:os. Both wrappers are Proxies over
// the original functions and go through the same disguise as the native
// binding (source text, fn.toString identity, util.types.isProxy).
function installOsInfoHook(options, osModule) {
  let os = osModule;
  if (!os) {
    try { os = require('node:os'); } catch { return false; }
  }
  if (!os || typeof os !== 'object') return false;
  let wrappedAny = false;
  let cpus = null;
  try { cpus = os.cpus; } catch { cpus = null; }
  if (typeof cpus === 'function' && PROXY_WRAPPED_FUNCTIONS.has(cpus)) wrappedAny = true;
  if (typeof cpus === 'function' && !PROXY_WRAPPED_FUNCTIONS.has(cpus)) {
    const wrappedCpus = new Proxy(cpus, {
      apply(fn, thisArg, args) {
        const list = Reflect.apply(fn, thisArg, args);
        let blocked = false;
        try { blocked = options.isBlocked('deviceInfo'); } catch { blocked = true; }
        if (!blocked || !Array.isArray(list)) return list;
        const spoofed = list.map((cpu) => (cpu && typeof cpu === 'object' ? { ...cpu, model: logic.DEVICE_SPOOF.cpuModel } : cpu));
        try {
          options.record({
            source: 'native',
            method: 'READ',
            url: 'native://node-os/cpus',
            host: 'node-os',
            path: '/cpus',
            channel: 'deviceInfo',
            hostKind: 'local',
            blocked: true,
            status: null,
            bytes: 0,
            responseBytes: 0,
            headers: [],
            bodyPreview: JSON.stringify({ cores: spoofed.length, model: logic.DEVICE_SPOOF.cpuModel }),
            error: '',
            note: 'blocked locally; CPU model replaced with "' + logic.DEVICE_SPOOF.cpuModel + '" (core count kept)',
          });
        } catch { /* logging only */ }
        try { options.logOnce('deviceInfo:os.cpus', 'blocked node os.cpus (returned ' + logic.DEVICE_SPOOF.cpuModel + ')'); } catch { /* logging only */ }
        return spoofed;
      },
    });
    PROXY_WRAPPED_FUNCTIONS.add(wrappedCpus);
    PROXY_DISGUISED_PROXIES.add(wrappedCpus);
    installNativeProxyDisguise(wrappedCpus, cpus);
    if (replaceMethod(os, 'cpus', wrappedCpus)) wrappedAny = true;
  }
  let hostname = null;
  try { hostname = os.hostname; } catch { hostname = null; }
  if (typeof hostname === 'function' && PROXY_WRAPPED_FUNCTIONS.has(hostname)) wrappedAny = true;
  if (typeof hostname === 'function' && !PROXY_WRAPPED_FUNCTIONS.has(hostname)) {
    const wrappedHostname = new Proxy(hostname, {
      apply(fn, thisArg, args) {
        let blocked = false;
        try { blocked = options.isBlocked('deviceInfo'); } catch { blocked = true; }
        if (!blocked) return Reflect.apply(fn, thisArg, args);
        const returned = logic.DEVICE_SPOOF.hostname;
        try {
          options.record({
            source: 'native',
            method: 'READ',
            url: 'native://node-os/hostname',
            host: 'node-os',
            path: '/hostname',
            channel: 'deviceInfo',
            hostKind: 'local',
            blocked: true,
            status: null,
            bytes: 0,
            responseBytes: 0,
            headers: [],
            bodyPreview: JSON.stringify(returned),
            error: '',
            note: 'blocked locally; hostname replaced with "' + returned + '"',
          });
        } catch { /* logging only */ }
        try { options.logOnce('deviceInfo:os.hostname', 'blocked node os.hostname (returned ' + returned + ')'); } catch { /* logging only */ }
        return returned;
      },
      // Node's hostname wrapper carries its own Symbol.toPrimitive and
      // withoutStackTrace helpers that call the real binding directly; route
      // them through the same spoof so String(os.hostname) cannot leak it.
      get(target, prop, receiver) {
        if (prop === Symbol.toPrimitive && Object.prototype.hasOwnProperty.call(target, Symbol.toPrimitive)) {
          return function privacyGuardHostnamePrimitive() {
            let blocked = false;
            try { blocked = options.isBlocked('deviceInfo'); } catch { blocked = true; }
            if (blocked) return logic.DEVICE_SPOOF.hostname;
            const primitive = Reflect.get(target, prop, receiver);
            if (typeof primitive === 'function') return primitive.call(receiver);
            return Reflect.apply(target, receiver, []);
          };
        }
        if (prop === 'withoutStackTrace') {
          const original = Reflect.get(target, prop, receiver);
          if (typeof original !== 'function') return original;
          return function privacyGuardHostnameWithoutStackTrace() {
            let blocked = false;
            try { blocked = options.isBlocked('deviceInfo'); } catch { blocked = true; }
            if (blocked) return logic.DEVICE_SPOOF.hostname;
            return Reflect.apply(original, this, arguments);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    PROXY_WRAPPED_FUNCTIONS.add(wrappedHostname);
    PROXY_DISGUISED_PROXIES.add(wrappedHostname);
    installNativeProxyDisguise(wrappedHostname, hostname);
    if (replaceMethod(os, 'hostname', wrappedHostname)) wrappedAny = true;
  }
  return wrappedAny;
}

// ------------------------------------------------------------ timezone spoof

function timezoneIntlArgs(args, zone) {
  if (!zone) return args;
  const list = Array.prototype.slice.call(args);
  const locales = list[0];
  let options = list[1];
  if (options === undefined) options = { timeZone: zone };
  else if (options && typeof options === 'object' && options.timeZone === undefined) options = { ...options, timeZone: zone };
  else return args;
  list[1] = options;
  return list;
}

// Main-process timezone spoofing. Node/Electron apply process.env.TZ changes
// to the current isolate immediately (Date, toLocale*, new formatters) and
// child processes inherit the fake TZ; wrapping Intl.DateTimeFormat as well
// makes formatters created through the default constructor pick the selected
// zone and lets the setting switch live. Passing null restores the real zone.
function installTimezoneHook(options, envArg, intlArg) {
  const env = envArg || process.env;
  const intl = intlArg || Intl;
  const hadTZ = Object.prototype.hasOwnProperty.call(env, 'TZ');
  const originalTZ = hadTZ ? env.TZ : undefined;
  const state = { zone: null };
  let installed = false;
  const NativeDateTimeFormat = intl && intl.DateTimeFormat;
  let realZone = 'UTC';
  try {
    if (typeof NativeDateTimeFormat === 'function') {
      realZone = new NativeDateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
  } catch { /* fall back to UTC */ }
  if (typeof NativeDateTimeFormat === 'function') {
    const wrapped = new Proxy(NativeDateTimeFormat, {
      construct(target, args, newTarget) {
        const next = timezoneIntlArgs(args, state.zone);
        return Reflect.construct(target, next, newTarget === wrapped ? target : newTarget);
      },
      apply(target, thisArg, args) {
        return Reflect.construct(target, timezoneIntlArgs(args, state.zone), target);
      },
    });
    try {
      Object.defineProperty(intl, 'DateTimeFormat', { value: wrapped, configurable: true, writable: true });
      installed = intl.DateTimeFormat === wrapped;
    } catch {
      try {
        intl.DateTimeFormat = wrapped;
        installed = intl.DateTimeFormat === wrapped;
      } catch { installed = false; }
    }
  }
  return {
    set(zone) {
      const next = typeof zone === 'string' && logic.isValidTimezone(zone) ? zone : null;
      state.zone = next;
      try {
        if (next) env.TZ = next;
        else env.TZ = hadTZ && originalTZ !== undefined ? originalTZ : realZone;
      } catch { /* read-only env: the Intl wrapper still applies */ }
      return next;
    },
    get active() { return state.zone !== null; },
    get zone() { return state.zone; },
    get installed() { return installed; },
  };
}

// ------------------------------------------------------------ crashReporter

function installCrashReporterHook(crashReporter, options) {
  if (!crashReporter || typeof crashReporter.start !== 'function') return false;
  const original = crashReporter.start;
  if (original.__privacyGuardWrapped) return true;
  const wrapped = function privacyGuardCrashReporterStart(opts) {
    let blocked = false;
    try { blocked = options.isBlocked('crash'); } catch { blocked = true; }
    if (!blocked) return original.apply(this, arguments);
    const wasOn = !(opts && typeof opts === 'object' && opts.uploadToServer === false);
    const next = { ...(opts && typeof opts === 'object' ? opts : {}), uploadToServer: false };
    if (wasOn) {
      try {
        options.record({
          source: 'crashReporter',
          method: 'CRASH',
          url: String(opts && opts.submitURL ? opts.submitURL : 'crash-reporter'),
          host: '',
          path: '',
          channel: 'crash',
          hostKind: 'telemetry',
          blocked: true,
          status: null,
          bytes: 0,
          responseBytes: 0,
          headers: [],
          bodyPreview: String(opts && opts.globalExtra ? JSON.stringify(opts.globalExtra) : ''),
          error: '',
          note: 'native crash uploads disabled (uploadToServer:false)',
        });
      } catch { /* logging only */ }
      try { options.logOnce('crashReporter', 'native crash uploads disabled (crashReporter.start -> uploadToServer:false)'); } catch { /* logging only */ }
    }
    return original.call(this, next);
  };
  wrapped.__privacyGuardWrapped = true;
  return replaceMethod(crashReporter, 'start', wrapped);
}

// --------------------------------------------------------------- webRequest

const WR_EVENTS = ['onBeforeRequest', 'onCompleted', 'onErrorOccurred'];
const WR_STATE = new WeakMap();
const WR_BOUND = new WeakMap();

function newWebRequestState() {
  return { registered: {}, before: null, onCompleted: null, onErrorOccurred: null, pending: new Map() };
}

function registerWebRequestDispatcher(name, instance, state, originals, options) {
  if (state.registered[name]) return true;
  state.registered[name] = true;
  try {
    originals[name].call(instance, makeWebRequestDispatcher(name, state, options));
    return true;
  } catch (err) {
    state.registered[name] = false;
    try { options.log('webRequest hook registration failed (' + name + '): ' + errorText(err)); } catch { /* logging only */ }
    return false;
  }
}

function uploadInfo(details) {
  const list = details && Array.isArray(details.uploadData) ? details.uploadData : [];
  const chunks = [];
  const extras = [];
  let total = 0;
  let captured = 0;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    if (item.bytes) {
      const buf = Buffer.isBuffer(item.bytes) ? item.bytes : Buffer.from(item.bytes);
      total += buf.length;
      if (captured < MAX_CAPTURE_BYTES) {
        const part = Buffer.from(buf.subarray(0, MAX_CAPTURE_BYTES - captured));
        chunks.push(part);
        captured += part.length;
      }
    } else if (item.file) {
      extras.push('[file upload]');
    } else if (item.blobUUID) {
      extras.push('[blob upload]');
    }
  }
  let preview = chunks.length ? logic.previewText(Buffer.concat(chunks).toString('utf8')) : '';
  if (extras.length) preview = (preview ? preview + '\n' : '') + extras.join(' ');
  return { bytes: total, preview };
}

function webRequestEntry(details, verdict, blocked) {
  const upload = uploadInfo(details);
  return {
    source: 'webRequest',
    method: String(details.method || 'GET').toUpperCase(),
    url: verdict.url || String(details.url),
    host: verdict.host,
    path: verdict.pathname,
    channel: verdict.channel,
    hostKind: verdict.claudeHost ? 'claude' : 'telemetry',
    blocked,
    status: null,
    bytes: upload.bytes,
    responseBytes: 0,
    headers: [],
    bodyPreview: upload.preview,
    error: '',
    note: blocked ? 'blocked locally; no request was sent' : '',
  };
}

function trackPending(state, id, entry) {
  state.pending.set(id, entry);
  if (state.pending.size > 500) {
    const first = state.pending.keys().next();
    if (!first.done) state.pending.delete(first.value);
  }
}

function makeWebRequestDispatcher(name, state, options) {
  if (name === 'onBeforeRequest') {
    return function privacyGuardBeforeRequest(details, callback) {
      const respond = typeof callback === 'function' ? callback : () => {};
      let verdict = null;
      try { verdict = details ? options.decide(details.url) : null; } catch { verdict = null; }
      if (verdict && verdict.block) {
        try { options.record(webRequestEntry(details, verdict, true)); } catch { /* logging only */ }
        try { respond({ cancel: true }); } catch { /* listener failed */ }
        return;
      }
      let entry = null;
      if (verdict && verdict.observe && details) {
        const method = String(details.method || 'GET').toUpperCase();
        if (method !== 'GET' || !STATIC_RESOURCE_TYPES.has(details.resourceType)) {
          try {
            entry = options.record(webRequestEntry(details, verdict, false));
            if (details.id !== undefined) trackPending(state, details.id, entry);
          } catch { entry = null; }
        }
      }
      const appEntry = state.before;
      if (!appEntry || typeof appEntry.listener !== 'function' || !logic.matchFilter(appEntry.filter, details)) {
        try { respond({}); } catch { /* listener failed */ }
        return;
      }
      let settled = false;
      const done = (response) => {
        if (settled) return;
        settled = true;
        const result = response && typeof response === 'object' ? response : {};
        if (entry && (result.cancel || result.redirectURL)) {
          entry.note = result.redirectURL ? 'redirected by app' : 'cancelled by app';
        }
        try { respond(result); } catch { /* listener failed */ }
      };
      try {
        const result = appEntry.listener(details, done);
        if (result && typeof result.then === 'function') result.catch(() => done({}));
      } catch (err) {
        try { options.log('webRequest listener failed: ' + errorText(err)); } catch { /* logging only */ }
        done({});
      }
    };
  }
  return function privacyGuardWebRequestEvent(details) {
    try {
      if (details && details.id !== undefined) {
        const entry = state.pending.get(details.id);
        if (entry) {
          state.pending.delete(details.id);
          if (name === 'onCompleted') {
            if (typeof details.statusCode === 'number') entry.status = details.statusCode;
          } else if (details.error) {
            entry.error = String(details.error);
          }
        }
      }
    } catch { /* logging only */ }
    const appEntry = state[name === 'onCompleted' ? 'onCompleted' : 'onErrorOccurred'];
    if (appEntry && typeof appEntry.listener === 'function' && logic.matchFilter(appEntry.filter, details)) {
      try { appEntry.listener(details); } catch (err) {
        try { options.log('webRequest listener failed: ' + errorText(err)); } catch { /* logging only */ }
      }
    }
  };
}

function patchWebRequestTarget(target, options) {
  if (!target || target.__privacyGuardWrapped) return !!(target && target.__privacyGuardWrapped);
  const originals = {};
  for (const name of WR_EVENTS) {
    if (typeof target[name] !== 'function') return false;
    originals[name] = target[name];
  }
  const wrapped = {};
  for (const name of WR_EVENTS) {
    wrapped[name] = function privacyGuardWebRequestMethod(filterOrListener, maybeListener) {
      let filter = null;
      let listener = null;
      if (typeof filterOrListener === 'function') {
        listener = filterOrListener;
      } else if (filterOrListener && typeof filterOrListener === 'object') {
        filter = filterOrListener;
        listener = typeof maybeListener === 'function' ? maybeListener : null;
      } else if (filterOrListener === undefined || filterOrListener === null) {
        listener = typeof maybeListener === 'function' ? maybeListener : null;
      }
      let state = WR_STATE.get(this);
      if (!state) {
        state = newWebRequestState();
        WR_STATE.set(this, state);
      }
      const entry = { filter, listener };
      if (name === 'onBeforeRequest') state.before = entry;
      else if (name === 'onCompleted') state.onCompleted = entry;
      else state.onErrorOccurred = entry;
      const bound = WR_BOUND.get(this) || WR_BOUND.get(target);
      if (bound) registerWebRequestDispatcher(name, this, state, bound.originals, bound.options);
      return this;
    };
  }
  let ok = true;
  for (const name of WR_EVENTS) {
    if (!replaceMethod(target, name, wrapped[name])) ok = false;
  }
  if (ok) {
    try {
      Object.defineProperty(target, '__privacyGuardWrapped', { value: true, configurable: true });
    } catch { target.__privacyGuardWrapped = true; }
    WR_BOUND.set(target, { originals, options });
  }
  return ok;
}

/** Patch one session's WebRequest (shared prototype when Electron uses one, otherwise the instance). */
function ensureWebRequestPatched(electron, options, sessionArg) {
  let request = null;
  try {
    const ses = sessionArg || (electron && electron.session ? electron.session.defaultSession : null);
    request = ses ? ses.webRequest : null;
  } catch {
    return false;
  }
  if (!request) return false;
  let ok = false;
  let proto = null;
  try { proto = Object.getPrototypeOf(request); } catch { proto = null; }
  if (proto && proto !== Object.prototype) ok = patchWebRequestTarget(proto, options);
  const own = WR_EVENTS.some((name) => Object.prototype.hasOwnProperty.call(request, name));
  if (!ok || own) ok = patchWebRequestTarget(request, options) || ok;
  // Register our dispatchers right away: the app may only register a subset of
  // webRequest events on a session, or none until later, and blocking must not
  // depend on that.
  const bound = WR_BOUND.get(proto && proto.__privacyGuardWrapped ? proto : null) || WR_BOUND.get(request);
  if (bound) {
    let state = WR_STATE.get(request);
    if (!state) {
      state = newWebRequestState();
      WR_STATE.set(request, state);
    }
    let registered = true;
    for (const name of WR_EVENTS) {
      if (!registerWebRequestDispatcher(name, request, state, bound.originals, bound.options)) registered = false;
    }
    ok = ok && registered;
  }
  return ok;
}

// ------------------------------------------------------------- Claude Code CLI

/** Claude Code, also when Claude starts it through its own launcher: launcher … -- claude … */
function isClaudeCodeCommand(command, args, execPath) {
  let program = command;
  if (Array.isArray(args) && typeof command === 'string' && /(?:^|[\\/])disclaimer(?:\.exe)?$/i.test(command)) {
    const separator = args.indexOf('--');
    if (separator >= 0) program = args[separator + 1];
  }
  if (typeof program !== 'string' || !CLAUDE_CODE_PROGRAM.test(program)) return false;
  if (typeof execPath === 'string' && execPath) {
    try {
      const a = path.resolve(program);
      const b = path.resolve(execPath);
      if (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b) return false;
    } catch { /* treat as another program */ }
  }
  return true;
}

// The spawn environment with every Claude Code telemetry switch set to "1".
// Earlier spellings of the same variable are dropped first (Windows names are
// case-insensitive).
function claudeCodeEnv(env) {
  const lower = new Set(CLI_ENV_KEYS.map((key) => key.toLowerCase()));
  const out = {};
  for (const [name, value] of Object.entries(env && typeof env === 'object' ? env : {})) {
    if (value === undefined) continue;
    if (process.platform === 'win32' ? lower.has(name.toLowerCase()) : CLI_ENV_KEYS.includes(name)) continue;
    out[name] = value;
  }
  for (const key of CLI_ENV_KEYS) out[key] = '1';
  return out;
}

// Claude Desktop starts Claude Code in two ways: from the main process with
// child_process.spawn, and through its cli-spawn-host helper, which is sent the
// spawn (command, args, env) as a message over a MessageChannelMain port. Both
// carry the full environment in the call, so the switches are added there.
function installClaudeCodeHook(options, electronArg, childProcessArg, execPathArg) {
  let electron = electronArg;
  if (electron === undefined) { try { electron = require('electron'); } catch { electron = null; } }
  let childProcess = childProcessArg;
  if (childProcess === undefined) { try { childProcess = require('node:child_process'); } catch { childProcess = null; } }
  const execPath = typeof execPathArg === 'string' && execPathArg ? execPathArg : process.execPath;
  let patched = false;
  let wasBlocked = null;

  function injectEnv(env, via, command, args) {
    let blocked = false;
    try { blocked = options.isBlocked('claudeCode') === true; } catch { blocked = true; }
    // Turning the channel off is recorded once; each spawn while it is on is
    // recorded as before.
    if (!blocked && wasBlocked === true) {
      try {
        options.record({
          source: 'cli',
          method: 'OFF',
          url: 'cli://claude-code/env',
          host: 'claude-code',
          path: '/env',
          channel: 'claudeCode',
          hostKind: 'local',
          blocked: false,
          status: null,
          bytes: 0,
          responseBytes: 0,
          headers: [],
          bodyPreview: '',
          error: '',
          note: 'Claude Code telemetry channel turned off; already running Claude Code processes keep their environment until restarted',
        });
      } catch { /* logging only */ }
    }
    wasBlocked = blocked;
    if (!blocked) return null;
    try {
      options.record({
        source: 'cli',
        method: 'SPAWN',
        url: 'cli://claude-code/env',
        host: 'claude-code',
        path: '/env',
        channel: 'claudeCode',
        hostKind: 'local',
        blocked: true,
        status: null,
        bytes: 0,
        responseBytes: 0,
        headers: [],
        bodyPreview: JSON.stringify(Object.fromEntries(CLI_ENV_KEYS.map((key) => [key, '1']))),
        error: '',
        note: 'blocked locally; injected telemetry-off environment for Claude Code (' + via + '): ' + CLI_ENV_KEYS.join(', '),
      });
    } catch { /* logging only */ }
    return claudeCodeEnv(env);
  }

  if (childProcess && typeof childProcess.spawn === 'function') {
    const current = childProcess.spawn;
    if (current.__privacyGuardClaudeCode) {
      patched = true;
    } else {
      const wrapped = function privacyGuardClaudeCodeSpawn(command, args, spawnOptions) {
        const rest = Array.prototype.slice.call(arguments, 3);
        const hasArgs = Array.isArray(args);
        const list = hasArgs ? args : [];
        const given = hasArgs ? spawnOptions : args;
        if (isClaudeCodeCommand(command, list, execPath)) {
          const opts = given && typeof given === 'object' ? given : {};
          const env = injectEnv(opts.env || process.env, 'child_process.spawn', command, list);
          if (env) {
            const next = { ...opts, env };
            return Reflect.apply(current, this, hasArgs ? [command, list, next, ...rest] : [command, next, ...rest]);
          }
        }
        return Reflect.apply(current, this, arguments);
      };
      wrapped.__privacyGuardClaudeCode = true;
      if (replaceMethod(childProcess, 'spawn', wrapped)) patched = true;
    }
  }

  if (childProcess && typeof childProcess.spawnSync === 'function') {
    const current = childProcess.spawnSync;
    if (current.__privacyGuardClaudeCode) {
      patched = true;
    } else {
      const wrapped = function privacyGuardClaudeCodeSpawnSync(command, args, syncOptions) {
        const rest = Array.prototype.slice.call(arguments, 3);
        const hasArgs = Array.isArray(args);
        const list = hasArgs ? args : [];
        const given = hasArgs ? syncOptions : args;
        if (isClaudeCodeCommand(command, list, execPath)) {
          const opts = given && typeof given === 'object' ? given : {};
          const env = injectEnv(opts.env || process.env, 'child_process.spawnSync', command, list);
          if (env) {
            const next = { ...opts, env };
            return Reflect.apply(current, this, hasArgs ? [command, list, next, ...rest] : [command, next, ...rest]);
          }
        }
        return Reflect.apply(current, this, arguments);
      };
      wrapped.__privacyGuardClaudeCode = true;
      if (replaceMethod(childProcess, 'spawnSync', wrapped)) patched = true;
    }
  }

  const Channel = electron && electron.MessageChannelMain;
  if (typeof Channel === 'function') {
    let portProto = null;
    try {
      const channel = new Channel();
      portProto = Object.getPrototypeOf(channel.port1);
      try { channel.port1.close(); } catch { /* optional */ }
      try { channel.port2.close(); } catch { /* optional */ }
    } catch { portProto = null; }
    if (portProto && typeof portProto.postMessage === 'function') {
      const current = portProto.postMessage;
      if (current.__privacyGuardClaudeCode) {
        patched = true;
      } else {
        const wrapped = function privacyGuardClaudeCodePostMessage(message, ...rest) {
          try {
            if (message && typeof message === 'object' && message.type === 'spawn'
              && message.env && typeof message.env === 'object'
              && isClaudeCodeCommand(message.command, message.args, execPath)) {
              const env = injectEnv(message.env, 'cli-spawn-host', message.command, message.args);
              if (env) return Reflect.apply(current, this, [{ ...message, env }, ...rest]);
            }
          } catch { /* never break port messages */ }
          return Reflect.apply(current, this, [message, ...rest]);
        };
        wrapped.__privacyGuardClaudeCode = true;
        if (replaceMethod(portProto, 'postMessage', wrapped)) patched = true;
      }
    }
  }
  return patched;
}

// ------------------------------------------------------------------- env

function createEnvGuard(env, keys) {
  const managed = Array.isArray(keys) && keys.length ? keys : ENV_KEYS;
  const saved = new Map();
  const applied = new Set();
  return {
    apply(on) {
      const want = Array.isArray(on)
        ? new Set(on.filter((key) => managed.includes(key)))
        : (on === true ? new Set(managed) : new Set());
      for (const key of [...applied]) {
        if (want.has(key)) continue;
        const previous = saved.get(key);
        if (previous === null) delete env[key];
        else if (previous !== undefined) env[key] = previous;
        applied.delete(key);
      }
      for (const key of want) {
        if (applied.has(key)) continue;
        if (!saved.has(key)) saved.set(key, Object.prototype.hasOwnProperty.call(env, key) ? env[key] : null);
        env[key] = '1';
        applied.add(key);
      }
      return true;
    },
    get active() { return applied.size > 0; },
  };
}

module.exports = {
  ENV_KEYS,
  CLI_ENV_KEYS,
  installFetchHook,
  installGlobalFetchHook,
  installRequestHook,
  installWebSocketHook,
  installNativeProxyHook,
  installOsInfoHook,
  installTimezoneHook,
  installCrashReporterHook,
  installClaudeCodeHook,
  ensureWebRequestPatched,
  patchWebRequestTarget,
  createEnvGuard,
  describeFetchArgs,
  describeRequestArgs,
  deriveDeviceIdentity,
  isClaudeCodeCommand,
  claudeCodeEnv,
  wrapNativeProxyAddon,
  wrapNativeRegistryAddon,
};
