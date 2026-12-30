'use strict';
// Where the loader keeps its data: loader/settings.cjs, shared with the installer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dataRoot, readSettings, decideRoot, readMarker, markerFiles } = require('../loader/settings.cjs');

function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llcc-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('an explicit LITELOADERCC_HOME wins over the marker', () => {
  const env = { LITELOADERCC_HOME: path.join('H:', 'mine'), APPDATA: path.join('C:', 'roaming') };
  assert.equal(decideRoot(env, path.join('G:', 'portable', 'LiteLoaderCC'), 'win32', path.join('C:', 'Users', 'x')),
    env.LITELOADERCC_HOME);
});

test('the installer marker wins over the old location', () => {
  const marker = path.join('G:', 'Tools', 'LiteLoaderCC');
  const env = { APPDATA: path.join('C:', 'roaming') };
  assert.equal(decideRoot(env, marker, 'win32', path.join('C:', 'Users', 'x')), marker);
});

test('without env or marker the legacy %APPDATA%\\LiteLoaderCC folder is used', () => {
  const env = { APPDATA: path.join('C:', 'roaming') };
  assert.equal(decideRoot(env, '', 'win32', path.join('C:', 'Users', 'x')),
    path.join(env.APPDATA, 'LiteLoaderCC'));
});

test('without APPDATA the default follows the platform', () => {
  assert.equal(decideRoot({}, '', 'win32', path.join('C:', 'Users', 'x')),
    path.join('C:', 'Users', 'x', 'AppData', 'Roaming', 'LiteLoaderCC'));
  assert.equal(decideRoot({}, '', 'darwin', '/Users/x'),
    path.join('/Users/x', 'Library', 'Application Support', 'LiteLoaderCC'));
});

test('reads dataRoot from the first usable marker and ignores broken ones', (t) => {
  const dir = folder(t);
  const data = path.join(dir, 'portable', 'LiteLoaderCC');
  const good = path.join(dir, 'liteloadercc.json');
  fs.writeFileSync(good, '\uFEFF' + JSON.stringify({ dataRoot: data }));
  assert.equal(readMarker([path.join(dir, 'missing.json'), good]), data);

  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{oops');
  const relative = path.join(dir, 'relative.json');
  fs.writeFileSync(relative, JSON.stringify({ dataRoot: 'relative/root' }));
  const unrelated = path.join(dir, 'unrelated.json');
  fs.writeFileSync(unrelated, JSON.stringify({ data: 'shared', claudeVersion: '1.0.0' }));
  assert.equal(readMarker([broken, relative, unrelated]), '');
  assert.equal(readMarker([]), '');
});

test('marker files sit in the resources folder and inside app.asar', () => {
  const resources = path.resolve('/res');
  assert.deepEqual(markerFiles(resources), [
    path.join(resources, 'liteloadercc.json'),
    path.join(resources, 'app.asar', 'loader', 'liteloadercc.json'),
  ]);
  assert.deepEqual(markerFiles(undefined), []);
});

test('settings are read from LITELOADERCC_HOME', (t) => {
  const root = folder(t);
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ proxy: 'http://127.0.0.1:2080' }));
  const env = { LITELOADERCC_HOME: root };
  assert.equal(dataRoot(env), root);
  assert.deepEqual(readSettings(env), { proxy: 'http://127.0.0.1:2080' });
});
