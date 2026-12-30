// LiteLoaderCC main-process bootstrap.
// Deployed at resources/app/loader/plugin-loader.cjs and used as the Electron
// main entry. It boots the plugin host, then hands control to the original
// Claude Desktop launcher located in resources/app/.vite/build/launcher.js.
'use strict';

const fs = require('fs');
const path = require('path');
const { dataRoot } = require('./settings.cjs');

// Resolve the host entry from Electron's resources directory rather than from
// __dirname alone: during development loader/ can be a junction to this repo,
// in which case __dirname points at the repository instead of resources/app.
const ENTRY_CANDIDATES = [
  path.join(process.resourcesPath, 'app', '.vite', 'build', 'launcher.js'),
  path.join(process.resourcesPath, 'app.asar', '.vite', 'build', 'launcher.js'),
  path.resolve(__dirname, '..', '.vite', 'build', 'launcher.js'),
];
const ORIGINAL_ENTRY = ENTRY_CANDIDATES.find((p) => fs.existsSync(p)) || ENTRY_CANDIDATES[0];
// Kept with the installer's other data; moved to loader.log.old past 2 MB.
const LOG = process.env.LITELOADERCC_LOG || path.join(dataRoot(process.env), 'logs', 'loader.log');
const MAX_LOG_BYTES = 2 * 1024 * 1024;
const t0 = Date.now();

try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); } catch {}

function rotateLog() {
  try {
    if (fs.statSync(LOG).size > MAX_LOG_BYTES) fs.renameSync(LOG, LOG + '.old');
  } catch {}
}

function log(msg) {
  try {
    rotateLog();
    fs.appendFileSync(LOG, `[${new Date().toISOString()}] [pid ${process.pid}] ${msg}\n`);
  } catch {}
}

log('=== plugin-loader entered ===');
log('execPath=' + process.execPath);
log('argv=' + JSON.stringify(process.argv));
log('versions=' + JSON.stringify({ electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome }));
log('resourcesPath=' + process.resourcesPath);

try {
  const electron = require('electron');
  const { app } = electron;
  log('electron module loaded: app=' + app.getName() + ' version=' + app.getVersion() + ' userData=' + app.getPath('userData'));
  try {
    require('./launch-options.cjs').applyLaunchOptions(electron, log);
  } catch (e) {
    // Opening the original data in "separate" mode would be worse than not starting.
    log('launch options failed: ' + (e && e.stack || e));
    app.exit(1);
  }
  try {
    require('./proxy.cjs').applyProxy(electron, log);
  } catch (e) {
    // Never fall back to a direct connection when a proxy may have been requested.
    log('proxy failed: ' + (e && e.stack || e));
    electron.dialog.showErrorBox(...require('./proxy.cjs').errorText(app));
    app.exit(1);
  }
  app.on('ready', () => {
    log('main-ready fired; uptimeMs=' + (Date.now() - t0));
  });
} catch (e) {
  log('electron require failed: ' + e.message);
}

// Boot the plugin host (plugin discovery, main-process plugin API,
// IPC registration, and renderer preload registration for sessions).
const DATA_ROOT = dataRoot(process.env);
let pluginHost = null;

// A hot update replaces only the host files, in <dataRoot>/loader/plugin-host.
// Everything that decides where data lives (this file, settings.cjs,
// plugin-home.cjs) stays the copy built into app.asar, so portable installs keep
// their data root after an update. A broken hot copy falls back to the built-in one.
function hostEntry() {
  const builtIn = path.join(__dirname, 'plugin-host', 'main.cjs');
  try {
    const hot = path.join(DATA_ROOT, 'loader', 'plugin-host');
    const needed = ['main.cjs', 'runtime-preload.cjs', 'state-store.cjs'];
    if (!needed.every((name) => fs.existsSync(path.join(hot, name)))) return builtIn;
    log('using hot-updated plugin host from ' + hot);
    return path.join(hot, 'main.cjs');
  } catch (e) {
    log('hot plugin host check failed: ' + (e && e.message || e));
    return builtIn;
  }
}

function startHost(file) {
  return require(file).init({
    // The installed app directory under WindowsApps is read-only for normal use,
    // so plugins (and the host log) live outside it.
    pluginHome: require('./plugin-home.cjs').resolvePluginHome(process.env, log),
    dataRoot: DATA_ROOT,
  });
}

try {
  const file = hostEntry();
  try {
    pluginHost = startHost(file);
  } catch (e) {
    if (file === path.join(__dirname, 'plugin-host', 'main.cjs')) throw e;
    log('hot plugin host failed, using the built-in one: ' + (e && e.stack || e));
    pluginHost = startHost(path.join(__dirname, 'plugin-host', 'main.cjs'));
  }
  // Hot-updated hosts from upstream do not set `dataRoot`; keep it for plugins.
  if (pluginHost && pluginHost.dataRoot === undefined && Object.isExtensible(pluginHost)) pluginHost.dataRoot = DATA_ROOT;
  global.__CLAUDE_PLUGIN_HOST__ = pluginHost;
  log('plugin host initialized: version=' + (pluginHost && pluginHost.version) + ' pluginHome=' + (pluginHost && pluginHost.pluginHome));
} catch (e) {
  log('plugin host init threw: ' + (e && e.stack || e));
}

log('handing off to original entry ' + ORIGINAL_ENTRY);
require(ORIGINAL_ENTRY);
