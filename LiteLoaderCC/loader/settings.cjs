'use strict';
// Per-user settings shared with the installer (installer/src-tauri/src/settings.rs).
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME_NAME = 'LiteLoaderCC';

/** Where older versions kept everything, and where non-portable installs still do. */
function platformRoot(env = process.env, platform = process.platform, home = os.homedir()) {
  let base;
  if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  else if (platform === 'linux') {
    const dir = env.XDG_CONFIG_HOME;
    base = dir && path.isAbsolute(dir) ? dir : path.join(home, '.config');
  } else base = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return path.join(base, HOME_NAME);
}

/** Reads `dataRoot` from a marker written by the installer; '' if there is none. */
function readMarker(files) {
  for (const file of files) {
    try {
      const marker = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
      if (marker && typeof marker.dataRoot === 'string' && path.isAbsolute(marker.dataRoot)) return marker.dataRoot;
    } catch { /* missing or damaged markers are ignored */ }
  }
  return '';
}

/** Markers written by the installer: macOS bundle marker, then the copy inside app.asar. */
function markerFiles(resourcesPath = process.resourcesPath) {
  if (!resourcesPath) return [];
  return [
    path.join(resourcesPath, 'liteloadercc.json'),
    path.join(resourcesPath, 'app.asar', 'loader', 'liteloadercc.json'),
  ];
}

/**
 * `LITELOADERCC_HOME` first, then the installer's marker, then the old location.
 * Kept in sync with `decide_root` in installer/src-tauri/src/settings.rs.
 */
function decideRoot(env = {}, marker = '', platform = process.platform, home = os.homedir()) {
  if (env.LITELOADERCC_HOME) return env.LITELOADERCC_HOME;
  if (marker) return marker;
  return platformRoot(env, platform, home);
}

function dataRoot(env = process.env) {
  return decideRoot(env, readMarker(markerFiles()));
}

/** Returns {} when nothing was saved. Throws when the file cannot be used. */
function readSettings(env = process.env) {
  const file = path.join(dataRoot(env), 'settings.json');
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error('cannot read ' + file + ': ' + e.message);
  }
}

module.exports = { dataRoot, readSettings, decideRoot, platformRoot, readMarker, markerFiles };
