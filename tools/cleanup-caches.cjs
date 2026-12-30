'use strict';
// One-time cleanup of Claude Desktop's local caches and cached real hostname.
// Run while Claude Desktop is closed (restart-verify.ps1 runs it before launch).
// Usage: node cleanup-caches.cjs [--dry-run] [--report <file>]
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const reportIdx = args.indexOf('--report');
const reportFile = reportIdx >= 0 && args[reportIdx + 1]
  ? path.resolve(args[reportIdx + 1])
  : path.join(__dirname, 'report.json');

// Cache / transient data that is safe to remove; login state (Network cookies,
// Local Storage, IndexedDB), user sessions and Claude Code binaries are kept.
const CACHE_ENTRIES = [
  'Cache', 'Code Cache', 'GPUCache', 'GPUPersistentCache',
  'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache',
  'Shared Dictionary', 'DIPS', 'DIPS-wal', 'Session Storage', 'blob_storage',
  'WebStorage', 'Extension State', 'VideoDecodeStats', 'shared_proto_db', 'fcache',
  'declarative_performance_observer.db', 'declarative_performance_observer.db-journal',
  'Crashpad', 'Crashpad-local', 'model-catalog', 'sentry', 'logs',
];

function sizeOf(target) {
  let total = 0;
  let files = 0;
  try {
    const st = fs.lstatSync(target);
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const child = sizeOf(path.join(target, entry.name));
        total += child.bytes;
        files += child.files;
      }
    } else {
      total = st.size;
      files = 1;
    }
  } catch { /* missing or unreadable */ }
  return { bytes: total, files };
}

function removeTarget(target, kind) {
  const exists = fs.existsSync(target);
  const info = { path: target, kind, existed: exists, removed: false, bytes: 0, files: 0, error: '' };
  if (!exists) return info;
  const measured = sizeOf(target);
  info.bytes = measured.bytes;
  info.files = measured.files;
  if (dryRun) return info;
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    info.removed = !fs.existsSync(target);
    if (!info.removed) info.error = 'still present after removal';
  } catch (err) {
    info.error = err && err.message ? err.message : String(err);
  }
  return info;
}

function scrubConfig(configFile) {
  const result = { path: configFile, existed: false, removedKeys: [], error: '' };
  if (!fs.existsSync(configFile)) return result;
  result.existed = true;
  if (dryRun) {
    try {
      const data = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      if (data && data.preferences && Object.prototype.hasOwnProperty.call(data.preferences, 'remoteToolsDeviceName')) {
        result.removedKeys.push('preferences.remoteToolsDeviceName');
      }
    } catch (err) { result.error = err && err.message ? err.message : String(err); }
    return result;
  }
  try {
    const raw = fs.readFileSync(configFile, 'utf8');
    const data = JSON.parse(raw);
    if (data && data.preferences && typeof data.preferences === 'object'
      && Object.prototype.hasOwnProperty.call(data.preferences, 'remoteToolsDeviceName')) {
      delete data.preferences.remoteToolsDeviceName;
      fs.writeFileSync(configFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
      JSON.parse(fs.readFileSync(configFile, 'utf8'));
      result.removedKeys.push('preferences.remoteToolsDeviceName');
    }
  } catch (err) {
    result.error = err && err.message ? err.message : String(err);
  }
  return result;
}

function profileRoots() {
  const local = process.env.LOCALAPPDATA;
  if (!local) return [];
  const roots = [];
  const threeP = path.join(local, 'Claude-3p');
  if (fs.existsSync(threeP)) roots.push(threeP);
  const dataRoot = path.join(local, 'Claude-Data');
  if (fs.existsSync(dataRoot)) {
    for (const entry of fs.readdirSync(dataRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(dataRoot, entry.name);
      if (fs.existsSync(path.join(dir, 'claude_desktop_config.json')) || fs.existsSync(path.join(dir, 'ant-did'))) {
        roots.push(dir);
      }
    }
  }
  return roots;
}

const report = {
  at: new Date().toISOString(),
  dryRun,
  profiles: [],
  configs: [],
  totals: { existed: 0, removed: 0, bytes: 0, files: 0, errors: 0 },
};

for (const root of profileRoots()) {
  const profile = { root, entries: [] };
  for (const name of CACHE_ENTRIES) {
    const info = removeTarget(path.join(root, name), 'cache');
    if (info.existed) {
      profile.entries.push(info);
      report.totals.existed++;
      if (info.removed) report.totals.removed++;
      report.totals.bytes += info.bytes;
      report.totals.files += info.files;
      if (info.error) report.totals.errors++;
    }
  }
  report.profiles.push(profile);
  const configFile = path.join(root, 'claude_desktop_config.json');
  if (fs.existsSync(configFile)) report.configs.push(scrubConfig(configFile));
}

try {
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), 'utf8');
} catch { /* report only */ }
console.log(JSON.stringify(report));
