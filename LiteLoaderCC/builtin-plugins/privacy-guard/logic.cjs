'use strict';
// Pure rules for privacy-guard: settings normalization, which URLs belong to
// Claude/Anthropic, which ones are telemetry, and small formatting helpers.
// Kept free of Electron so the rules can be tested with plain Node.

const CHANNELS = ['eventLogging', 'rum', 'crash', 'updater', 'favicons', 'dictation', 'otlp', 'systemProxy', 'analytics', 'deviceInfo', 'claudeCode'];
const PREVIEW_LIMIT = 4000;

// Time zones offered in the settings page. Any valid IANA name is accepted
// from plugin-host.json; these are the common choices shown in the GUI.
const DEFAULT_TIMEZONE = 'UTC';
const TIMEZONES = Object.freeze([
  'UTC',
  'Pacific/Honolulu', 'America/Anchorage', 'America/Los_Angeles', 'America/Denver',
  'America/Phoenix', 'America/Chicago', 'America/Mexico_City', 'America/New_York',
  'America/Toronto', 'America/Halifax', 'America/St_Johns', 'America/Sao_Paulo',
  'America/Argentina/Buenos_Aires', 'America/Bogota', 'America/Lima', 'America/Caracas',
  'Europe/London', 'Europe/Dublin', 'Europe/Lisbon', 'Europe/Paris', 'Europe/Berlin',
  'Europe/Amsterdam', 'Europe/Madrid', 'Europe/Rome', 'Europe/Zurich', 'Europe/Stockholm',
  'Europe/Warsaw', 'Europe/Athens', 'Europe/Helsinki', 'Europe/Kyiv', 'Europe/Istanbul',
  'Europe/Moscow', 'Africa/Cairo', 'Africa/Lagos', 'Africa/Nairobi', 'Africa/Johannesburg',
  'Asia/Jerusalem', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Tehran', 'Asia/Karachi',
  'Asia/Kolkata', 'Asia/Dhaka', 'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Singapore',
  'Asia/Kuala_Lumpur', 'Asia/Hong_Kong', 'Asia/Shanghai', 'Asia/Taipei', 'Asia/Manila',
  'Asia/Seoul', 'Asia/Tokyo', 'Australia/Perth', 'Australia/Adelaide', 'Australia/Brisbane',
  'Australia/Sydney', 'Pacific/Auckland', 'Pacific/Fiji',
]);

function isValidTimezone(zone) {
  if (typeof zone !== 'string' || !zone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0);
    return true;
  } catch {
    return false;
  }
}

function normalizeTimezone(zone) {
  return isValidTimezone(zone) ? zone : DEFAULT_TIMEZONE;
}

function defaultChannels() {
  const channels = {};
  for (const channel of CHANNELS) channels[channel] = true;
  return channels;
}

// Defaults block every known telemetry channel from the first start on, even
// when the settings file has no entry for this plugin yet.
const DEFAULTS = () => ({
  enabled: true,
  observe: true,
  channels: defaultChannels(),
  timezone: DEFAULT_TIMEZONE,
});

function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const channels = src.channels && typeof src.channels === 'object' ? src.channels : {};
  const normalized = {};
  for (const channel of CHANNELS) normalized[channel] = channels[channel] !== false;
  return {
    enabled: src.enabled !== false,
    observe: src.observe !== false,
    channels: normalized,
    timezone: normalizeTimezone(src.timezone),
  };
}

/** Whether stored settings already carry this plugin's own switches. */
function isInitialized(raw) {
  if (!(raw && typeof raw === 'object'
    && typeof raw.enabled === 'boolean'
    && typeof raw.observe === 'boolean'
    && typeof raw.timezone === 'string'
    && raw.channels && typeof raw.channels === 'object')) return false;
  return CHANNELS.every((channel) => typeof raw.channels[channel] === 'boolean');
}

const CLAUDE_DOMAINS = ['claude.ai', 'claude.com', 'anthropic.com', 'claudeusercontent.com'];
const DATADOG_DOMAINS = ['datadoghq.com', 'datadoghq.eu', 'ddog-gov.com'];
const SENTRY_DOMAINS = ['sentry.io', 'sentry.invalid'];
const FAVICON_HOSTS = ['gstatic.com'];

function hostIn(host, domains, allowHyphenPrefix = false) {
  for (const domain of domains) {
    if (host === domain || host.endsWith('.' + domain)) return true;
    // Datadog's browser intake hosts are named browser-intake-<region>-<domain>,
    // e.g. browser-intake-datadoghq.com, without a dot before the domain.
    if (allowHyphenPrefix && host.endsWith('-' + domain)) return true;
  }
  return false;
}

/**
 * Identify a URL. `channel` is one of CHANNELS when the URL is one of Claude's
 * telemetry/auxiliary outbound endpoints, otherwise null. `claudeHost` marks
 * Anthropic's own domains; `telemetryHost` marks the third-party collectors.
 */
function classifyUrl(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return null; }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ws:' && protocol !== 'wss:') return null;
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
  const pathname = parsed.pathname || '/';
  const claudeHost = hostIn(host, CLAUDE_DOMAINS);
  const datadogHost = hostIn(host, DATADOG_DOMAINS, true);
  const sentryHost = hostIn(host, SENTRY_DOMAINS) || host === 'f.a.k';
  const googleFaviconHost = host === 'www.google.com' || host === 'google.com';
  const gstaticHost = hostIn(host, FAVICON_HOSTS);
  let channel = null;
  if (/^\/api\/event_logging(?:\/|$)/.test(pathname)) channel = 'eventLogging';
  else if (pathname === '/api/v2/rum' || datadogHost) channel = 'rum';
  else if (/^\/api\/landfill(?:\/|$)/.test(pathname) || sentryHost) channel = 'crash';
  else if (claudeHost && (/^\/api\/desktop\/(?:[^/]+\/)*update$/.test(pathname)
    || /^\/api\/desktop\/linux(?:\/|$)/.test(pathname))) channel = 'updater';
  else if ((googleFaviconHost && pathname === '/s2/favicons') || (gstaticHost && pathname === '/faviconV2')) channel = 'favicons';
  else if (/^\/api\/ws\/speech_to_text\/voice_stream(?:\/|$)/.test(pathname)
    || pathname === '/v1/desktop/dictation/ticket') channel = 'dictation';
  else if (/^\/v1\/desktop\/otlp(?:\/|$)/.test(pathname)
    || /\/v1\/(?:logs|traces|metrics)$/.test(pathname)) channel = 'otlp';
  else if (pathname === '/api/mojito/v1'
    || /^\/api\/organizations\/[^/]+\/experiences\/track$/.test(pathname)
    || /^\/api\/frame\/track(?:\/|$)/.test(pathname)
    || pathname === '/api/frame/telemetry'
    || /^\/claudeai-rpc\/.*ClientMetricsService\/ReportMetrics$/.test(pathname)
    || pathname === '/v1/desktop/diagnostic_counts') channel = 'analytics';
  return {
    url: parsed.href,
    protocol,
    host,
    pathname,
    search: parsed.search,
    claudeHost,
    telemetryHost: datadogHost || sentryHost || googleFaviconHost || gstaticHost,
    channel,
  };
}

/** What to do with a URL under the given settings. */
function decide(url, settings) {
  const info = classifyUrl(url);
  if (!info) return null;
  const s = normalizeSettings(settings);
  const block = info.channel !== null && s.enabled === true && s.channels[info.channel] === true;
  const observe = s.observe === true && (info.claudeHost || info.channel !== null);
  return { ...info, block, observe };
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function globToRegExp(pattern) {
  return new RegExp('^' + pattern.split('*').map(escapeRegExp).join('.*') + '$');
}

// Electron/Chrome webRequest URL pattern, e.g. `https://claude.ai/*` or `*://*/*`.
function matchPattern(pattern, url) {
  if (typeof pattern !== 'string' || !pattern) return false;
  if (pattern === '<all_urls>') return true;
  const m = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)?$/i.exec(pattern);
  if (!m) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
  if (m[1] !== '*' && m[1].toLowerCase() !== scheme) return false;
  const host = (parsed.hostname || '').toLowerCase();
  const patternHost = m[2].toLowerCase();
  if (patternHost === '*') {
    // any host
  } else if (patternHost.startsWith('*.')) {
    const base = patternHost.slice(2);
    if (host !== base && !host.endsWith('.' + base)) return false;
  } else if (patternHost.includes('*')) {
    if (!globToRegExp(patternHost).test(host)) return false;
  } else if (host !== patternHost) {
    return false;
  }
  const patternPath = m[3] || '/*';
  return globToRegExp(patternPath).test((parsed.pathname || '/') + (parsed.search || ''));
}

/** Does a webRequest `filter` (`{urls, types}`) accept these details? */
function matchFilter(filter, details) {
  if (!filter || typeof filter !== 'object') return true;
  if (Array.isArray(filter.types) && filter.types.length > 0) {
    if (!details || !filter.types.includes(details.resourceType)) return false;
  }
  if (!Array.isArray(filter.urls) || filter.urls.length === 0) return true;
  const url = details && details.url ? String(details.url) : '';
  return filter.urls.some((pattern) => matchPattern(pattern, url));
}

const SECRET_HEADER = /authorization|cookie|api[-_]?key|token|secret|anthropic-device-id/i;

// Generic machine/OS values substituted while the deviceInfo channel is on:
// the spoofed registry values and os.cpus()/os.hostname() results, and the
// headers/query fields sent on allowed Anthropic requests. Kept consistent
// with each other (Windows 10 22H2 build 19045, 8 GB RAM -> device class "8").
const DEVICE_SPOOF = Object.freeze({
  osVersion: '10.0.19045',
  memoryGb: '8',
  deviceClass: '8',
  cpuModel: 'Generic x64 Processor',
  hostname: 'DESKTOP-8H2K4Q1',
  buildLabEx: '19045.1.amd64fre.vb_release.191206-1406',
  ubr: '3803',
  editionId: 'Professional',
  currentBuild: '19045',
  displayVersion: '22H2',
  productName: 'Windows 10 Pro',
  installationType: 'Client',
});

// Replacement for one identifying header; undefined keeps the header as is.
function deviceHeaderReplacement(name, spoof) {
  const s = spoof || {};
  switch (String(name).toLowerCase()) {
    case 'anthropic-client-total-memory-gb': return s.memoryGb !== undefined ? s.memoryGb : DEVICE_SPOOF.memoryGb;
    case 'anthropic-client-device-class': return s.deviceClass !== undefined ? s.deviceClass : DEVICE_SPOOF.deviceClass;
    case 'anthropic-client-os-version': return s.osVersion !== undefined ? s.osVersion : DEVICE_SPOOF.osVersion;
    case 'anthropic-client-timezone': return typeof s.timezone === 'string' && s.timezone ? s.timezone : DEFAULT_TIMEZONE;
    case 'anthropic-device-id': return typeof s.deviceId === 'string' && s.deviceId ? s.deviceId : null;
    default: return undefined;
  }
}

// Updater check URLs carry device_id and os_version. An allowed check keeps
// version/maxVersion, replaces device_id with the stable fake UUID and reports
// the generic OS version.
function neutralizeUpdaterUrl(url, deviceId) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return null; }
  let changed = false;
  if (parsed.searchParams.has('device_id')) {
    if (typeof deviceId === 'string' && deviceId) parsed.searchParams.set('device_id', deviceId);
    else parsed.searchParams.delete('device_id');
    changed = true;
  }
  if (parsed.searchParams.has('os_version')) {
    if (parsed.searchParams.get('os_version') !== DEVICE_SPOOF.osVersion) {
      parsed.searchParams.set('os_version', DEVICE_SPOOF.osVersion);
    }
    changed = true;
  }
  return changed ? parsed.href : null;
}

function headerPairs(headers) {
  if (!headers || typeof headers !== 'object') return [];
  try {
    if (!Array.isArray(headers) && typeof headers.forEach === 'function' && typeof headers.get === 'function') {
      const out = [];
      headers.forEach((value, name) => out.push([String(name), String(value)]));
      return out;
    }
  } catch { /* fall through */ }
  if (Array.isArray(headers)) {
    const out = [];
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length >= 2) out.push([String(pair[0]), String(pair[1])]);
      else if (pair && typeof pair === 'object') out.push([String(pair.name || ''), String(pair.value || '')]);
    }
    return out;
  }
  return Object.entries(headers).map(([name, value]) => [
    String(name), Array.isArray(value) ? value.join(', ') : String(value),
  ]);
}

/** Headers safe to show in the page: credentials are masked, values trimmed. */
function sanitizeHeaders(headers, limit = 24) {
  return headerPairs(headers).slice(0, limit).map(([name, value]) => {
    if (SECRET_HEADER.test(name)) {
      const scheme = /^(Bearer|Basic|Token)\s+/i.exec(value);
      return [name, scheme ? scheme[1] + ' •••' : '•••'];
    }
    return [name, value.length > 300 ? value.slice(0, 300) + '…' : value];
  });
}

/** Body text for the log: capped, with a note when it was cut. */
function previewText(text) {
  const value = typeof text === 'string' ? text : String(text === undefined || text === null ? '' : text);
  if (value.length <= PREVIEW_LIMIT) return value;
  const total = Buffer.byteLength(value, 'utf8');
  return value.slice(0, PREVIEW_LIMIT) + '\n… (truncated; ' + total + ' bytes total)';
}

module.exports = {
  CHANNELS,
  PREVIEW_LIMIT,
  DEFAULT_TIMEZONE,
  TIMEZONES,
  isValidTimezone,
  normalizeTimezone,
  DEFAULTS,
  defaultChannels,
  normalizeSettings,
  isInitialized,
  classifyUrl,
  decide,
  matchPattern,
  matchFilter,
  headerPairs,
  sanitizeHeaders,
  previewText,
  DEVICE_SPOOF,
  deviceHeaderReplacement,
  neutralizeUpdaterUrl,
};
