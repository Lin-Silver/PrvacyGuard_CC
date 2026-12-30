'use strict';
// Finds and installs new versions of plugins that have a GitHub repository, and
// hot-updates the LiteLoaderCC plugin host. A version is a tag "v1.2.3". jsDelivr
// answers without an account or a rate limit that matters here: the newest tag
// and the files of a tag with their hashes; it serves the repository at that
// tag, not what is attached to the GitHub release. The LiteLoaderCC repository
// is too large for jsDelivr's file listing (HTTP 403 over 50 MB), so its three
// plugin-host files are fetched directly by name and checked instead.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const API = 'https://data.jsdelivr.com/v1/packages/gh/';
const CDNS = ['https://cdn.jsdelivr.net/gh/', 'https://fastly.jsdelivr.net/gh/'];
const REPOSITORY = /^(?:https:\/\/github\.com\/)?([a-z0-9-]{1,39}\/[a-z0-9._-]{1,100}?)(?:\.git)?\/?$/i;
const VERSION = /^(\d{1,9})\.(\d{1,9})\.(\d{1,9})$/;
const LOADER = 'LiteLoaderCC/LiteloaderCC';
// Official plugins from before plugin.json had a repository.
const KNOWN = {
  'devtools-plugin': 'LiteLoaderCC/LiteloaderCC-Devtools',
  'network-inspector': 'LiteLoaderCC/LiteloaderCC-NetworkInspector',
  'anti-check': 'LiteLoaderCC/LiteloaderCC-AntiCheck',
};
const CACHE_TIME = 30 * 60 * 1000;
const TIMEOUT = 15 * 1000;
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;
const PARALLEL = 6;
const RAW = 'https://raw.githubusercontent.com/';
// The plugin host files a hot update replaces, and nothing else: the loader
// bootstrap and the files that decide where data lives stay built into app.asar.
const LOADER_HOST_FILES = ['main.cjs', 'runtime-preload.cjs', 'state-store.cjs'];
const MAX_HOST_FILE = 1024 * 1024;

/** "owner/name" of the plugin's repository, or null. */
function repositoryOf({ id, manifest }) {
  const value = manifest.repository ?? (Object.hasOwn(KNOWN, id) ? KNOWN[id] : null);
  return typeof value === 'string' ? REPOSITORY.exec(value)?.[1] ?? null : null;
}

/** Whether version a is newer than b. Only plain x.y.z versions are offered. */
function isNewer(a, b) {
  const next = VERSION.exec(a);
  if (!next) return false;
  const current = VERSION.exec(String(b).split(/[-+]/)[0]);
  if (!current) return true;
  for (let i = 1; i <= 3; i++) {
    if (Number(next[i]) !== Number(current[i])) return Number(next[i]) > Number(current[i]);
  }
  return false;
}

/** The version in the plugin directory, which is not the running one after an update. */
function installedVersion({ dir, manifest }) {
  let current = manifest;
  try {
    current = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8').replace(/^\uFEFF/, ''));
  } catch { /* removed or being edited */ }
  return String(current?.version || '0.0.0');
}

/** Check a file list from jsDelivr and return the files to install. */
function selectFiles(list) {
  if (!Array.isArray(list)) throw new Error('unexpected file list');
  const files = [];
  let total = 0;
  for (const { name, hash, size } of list) {
    if (typeof name !== 'string' || typeof hash !== 'string' || !Number.isSafeInteger(size) || size < 0) {
      throw new Error('unexpected file list');
    }
    const parts = name.replace(/^\//, '').split('/');
    if (parts[0].startsWith('.') && !parts.includes('..')) continue; // .github, .gitignore
    // Also refuses names that Windows would read as another path or a stream.
    if (parts.some((part) => !part || /[\\:*?"<>|\0-\x1f]|^\.+$|[. ]$/.test(part))) {
      throw new Error(`invalid file name: ${name}`);
    }
    total += size;
    files.push({ name: parts.join('/'), hash, size });
  }
  if (files.length > MAX_FILES) throw new Error(`more than ${MAX_FILES} files`);
  if (total > MAX_BYTES) throw new Error(`larger than ${MAX_BYTES / 1024 / 1024} MB`);
  return files;
}

/** Write all files, or put the old ones back. plugin.json comes last. */
function writeFiles(dir, files) {
  const isManifest = ({ name }) => name === 'plugin.json';
  const undo = [];
  try {
    for (const { name, data } of [...files.filter((f) => !isManifest(f)), ...files.filter(isManifest)]) {
      const file = path.join(dir, ...name.split('/'));
      const old = fs.existsSync(file) ? fs.readFileSync(file) : null;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      undo.push(() => (old ? fs.writeFileSync(file, old) : fs.rmSync(file, { force: true })));
      fs.writeFileSync(file, data);
    }
  } catch (e) {
    for (const step of undo.reverse()) {
      try { step(); } catch { /* keep restoring the others */ }
    }
    throw e;
  }
}

/** `fetch` is injected, so that this works without Electron in tests. */
function createUpdater({ fetch, log }) {
  const cache = new Map(); // repository -> { at, version }
  const busy = new Set(); // plugin ids

  async function request(url) {
    const response = await fetch(url, {
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} from ${new URL(url).host}`), { status: response.status });
    return response;
  }

  /** The newest tagged version, or null without one. */
  async function latest(repository, force) {
    const known = cache.get(repository);
    if (known && !force && Date.now() - known.at < CACHE_TIME) return known.version;
    let version = null;
    try {
      ({ version } = await (await request(`${API}${repository}/resolved`)).json());
    } catch (e) {
      if (e.status !== 404) throw e; // 404: no such repository, or a private one
    }
    version = VERSION.test(version) ? version : null;
    cache.set(repository, { at: Date.now(), version });
    return version;
  }

  /** Returns { updates: { id: version }, failed: number of repositories }. */
  async function check(records, force) {
    const updates = {};
    let failed = 0;
    await Promise.all(records.map(async (record) => {
      const repository = repositoryOf(record);
      if (!repository) return;
      try {
        const version = await latest(repository, force);
        if (version && isNewer(version, installedVersion(record))) updates[record.id] = version;
      } catch (e) {
        failed++;
        log(`update check of ${record.id} failed: ${e.message}`);
      }
    }));
    return { updates, failed };
  }

  /** The same for LiteLoaderCC, which includes the plugins without a repository. */
  async function checkLoader(current, force) {
    try {
      const version = await latest(LOADER, force);
      return { loader: version && isNewer(version, current) ? version : null, failed: 0 };
    } catch (e) {
      log(`update check of LiteLoaderCC failed: ${e.message}`);
      return { loader: null, failed: 1 };
    }
  }

  async function download(repository, version, { name, hash, size }) {
    const file = `${repository}@${version}/${name.split('/').map(encodeURIComponent).join('/')}`;
    let error;
    for (const cdn of CDNS) {
      try {
        const data = Buffer.from(await (await request(cdn + file)).arrayBuffer());
        if (data.length !== size || crypto.createHash('sha256').update(data).digest('base64') !== hash) {
          throw new Error('content does not match its hash');
        }
        return { name, data };
      } catch (e) {
        error = e;
      }
    }
    throw new Error(`cannot download ${name}: ${error.message}`);
  }

  async function install(record) {
    const { id, dir } = record;
    const repository = repositoryOf(record);
    if (!repository) throw new Error(`${id} has no repository to update from`);
    // Do not write into someone's working copy.
    if (fs.lstatSync(dir).isSymbolicLink() || fs.existsSync(path.join(dir, '.git'))) {
      throw new Error(`${id} is a link or a git checkout, update it there`);
    }
    const version = await latest(repository, true);
    const from = installedVersion(record);
    if (!version || !isNewer(version, from)) throw new Error(`${id} ${from} is already the newest version`);

    const listing = await (await request(`${API}${repository}@${version}?structure=flat`)).json();
    const wanted = selectFiles(listing.files);
    const files = [];
    const queue = [...wanted];
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        files.push(await download(repository, version, next));
      }
    }));

    const manifestFile = files.find(({ name }) => name === 'plugin.json');
    if (!manifestFile) throw new Error('the new version has no plugin.json');
    const manifest = JSON.parse(manifestFile.data.toString('utf8').replace(/^\uFEFF/, ''));
    if (manifest.id !== id) throw new Error(`the new version is another plugin: ${manifest.id}`);
    if (manifest.version !== version) {
      throw new Error(`tag v${version} contains version ${manifest.version}`);
    }
    writeFiles(dir, files);
    log(`updated ${id} from ${from} to ${version}, ${files.length} file(s) from ${repository}`);
    return version;
  }

  /** One plugin-host file of a tag: CDNs first, then GitHub raw. */
  async function fetchLoaderFile(version, name) {
    const pathInRepo = `loader/plugin-host/${name}`;
    const sources = [
      ...CDNS.map((cdn) => `${cdn}${LOADER}@${version}/${pathInRepo}`),
      `${RAW}${LOADER}/v${version}/${pathInRepo}`,
    ];
    let error;
    for (const url of sources) {
      try {
        const data = Buffer.from(await (await request(url)).arrayBuffer());
        if (!data.length || data.length > MAX_HOST_FILE) throw new Error('unexpected file size');
        return data;
      } catch (e) {
        error = e;
      }
    }
    throw new Error(`cannot download ${pathInRepo}: ${error.message}`);
  }

  /** Replace <dataRoot>/loader/plugin-host with the host files of the newest tag. */
  async function updateLoader(current, targetDir) {
    const version = await latest(LOADER, true);
    if (!version) throw new Error('LiteLoaderCC has no tagged release to update to');
    if (!isNewer(version, current)) throw new Error(`LiteLoaderCC ${current} is already the newest version`);
    const files = await Promise.all(LOADER_HOST_FILES.map(async (name) => ({ name, data: await fetchLoaderFile(version, name) })));
    const main = files.find(({ name }) => name === 'main.cjs').data.toString('utf8');
    const host = /HOST_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(main);
    if (!host) throw new Error(`tag v${version} has no plugin host version in loader/plugin-host/main.cjs`);
    if (host[1] !== version) throw new Error(`tag v${version} contains plugin host ${host[1]}`);
    for (const { name, data } of files) {
      try {
        new vm.Script(data.toString('utf8'), { filename: `loader/plugin-host/${name}` });
      } catch (e) {
        throw new Error(`tag v${version} has an invalid loader/plugin-host/${name}: ${e.message}`);
      }
    }
    if (fs.existsSync(targetDir) && fs.lstatSync(targetDir).isSymbolicLink()) {
      throw new Error(`${targetDir} is a link, update it there`);
    }
    writeFiles(targetDir, files);
    log(`updated LiteLoaderCC loader plugin-host from ${current} to ${version}, ${files.length} file(s) from ${LOADER}`);
    return version;
  }

  return {
    check,
    checkLoader,
    updateLoader,
    async update(record) {
      if (busy.has(record.id)) throw new Error(`${record.id} is already being updated`);
      busy.add(record.id);
      try {
        return await install(record);
      } finally {
        busy.delete(record.id);
      }
    },
  };
}

module.exports = { createUpdater, installedVersion, isNewer, repositoryOf, selectFiles, writeFiles };
