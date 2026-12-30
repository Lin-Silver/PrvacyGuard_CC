# Privacy Guard

**A Claude Desktop privacy blocking and spoofing plugin built on the [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC) plugin framework.**

Privacy Guard is a built-in LiteLoaderCC plugin (plugin id `privacy-guard`, current version `1.5.0`). It permanently blocks Claude Desktop's telemetry and auxiliary outbound channels at the Electron network layer, shows the traffic Claude Desktop sends to Claude / Anthropic and third-party collectors, and spoofs local device identifiers, the Windows system proxy probe result, device request headers and the system time zone.

- **LiteLoaderCC is the base framework.** Privacy Guard relies on the LiteLoaderCC plugin host (`loader/plugin-host`) to load it, persist its settings (`plugins/plugin-host.json`), and bridge RPC and the settings page. LiteLoaderCC loads it in Claude Desktop's main process from the plugin directory (default `<data root>/plugins/privacy-guard`). The [`LiteLoaderCC/`](LiteLoaderCC/) directory in this repository is the **LiteLoaderCC fork source snapshot** used by this project (it bundles the `privacy-guard`, `anti-check` and `liteloader-home` plugins plus this fork's portable data root, Patch Keeper auto-repair, plugin/loader hot updates and automatic updates).
- **The official Anti Check is a different built-in plugin** (`builtin-plugins/anti-check`, upstream `LiteLoaderCC/LiteloaderCC-AntiCheck`). It displays and mocks Claude's device checks (`device_check_token` / `umber-finch`). The two plugins have different goals and can run together; see the comparison below.

<p align="center">
  <img src="docs/privacy-guard-ui.png" alt="Privacy Guard settings page (screenshot from the real Chromium renderer test)" width="820">
</p>

<p align="center"><sub>Privacy Guard settings page (renderer test screenshot): one-click permanent block, ten channel switches, hook chips, time zone selector and traffic log</sub></p>

[简体中文](README.md) · **English**

## Contents

- [What it solves](#what-it-solves)
- [Feature overview](#feature-overview)
- [Comparison with the official Anti Check](#comparison-with-the-official-anti-check)
- [The ten blocked channels](#the-ten-blocked-channels)
- [Traffic viewer and one-click permanent block](#traffic-viewer-and-one-click-permanent-block)
- [Device info spoofing and time zone spoofing](#device-info-spoofing-and-time-zone-spoofing)
- [Install and use](#install-and-use)
- [Repository layout](#repository-layout)
- [Tests](#tests)
- [Tool: one-time cache cleanup](#tool-one-time-cache-cleanup)
- [Documentation and audit records](#documentation-and-audit-records)
- [Limitations and notes](#limitations-and-notes)
- [License](#license)

## What it solves

A reverse-engineering audit of Claude Desktop (verified on the Windows 20.3155.2 and 20.10192.0.0 builds) showed that the app enables several telemetry and auxiliary outbound channels by default (event logging, Datadog RUM, Sentry crash reports, auto-update checks, Google connector favicons, dictation WebSocket, OTLP export, web product analytics, …) and reads local identifiers (registry `MachineGuid` and Windows version values, `os.cpus()` model, `os.hostname()`, the system proxy probe result, device request headers, time zone, …). Evidence is in the [audit record](docs/desktop-privacy-audit-20.3155.2.zh-CN.md) (Chinese) and the [LiteLoaderCC docs](LiteLoaderCC/docs/desktop-privacy-guide.md).

Privacy Guard's goals:

1. **Blocked by default**: a fresh install blocks all ten channels on first start and writes that to `plugin-host.json`. It does not depend on Claude's own settings (`disableEssentialTelemetry` etc.), so a Claude update cannot silently turn the block off.
2. **Visible**: the settings page shows requests sent to Claude / Anthropic (in-memory ring buffer, newest 300; headers masked, body preview capped at 4000 characters).
3. **Spoofed local info**: registry values, CPU model, hostname, device headers, updater `device_id`, system proxy probe result and system time zone all return generic or fake values.
4. **One click, permanent**: the **Block all telemetry permanently** button turns on the master switch and every channel and writes the file again; it survives restarts and updates.

## Feature overview

- **10 individually switchable outbound channels**, all blocked by default (`enabled: true`). Blocking happens at the Electron network layer; blocked requests get a synthetic response (`200 {}` or `202`) and never reach the server.
- **10 runtime hooks**: `electron.net.fetch`, Node `globalThis.fetch`, `electron.net.request`, `electron.net.WebSocket`, `session.webRequest` (composed with Claude's own listeners), `electron.crashReporter.start`, the `claude-native` native addon exports (`readWindowsProxySetting` / `readRegistryValues`, wrapped with native-looking disguise), `node:os` (`os.cpus` / `os.hostname`), `process.env.TZ` + `Intl.DateTimeFormat` (main-process time zone), and telemetry environment variables for child processes.
- **Renderer time zone spoofing**: a main-frame preload registered with `session.registerPreloadScript` injects the `Date` / `Intl` override into the main world before page scripts run; subframes get it through `frame-created` / navigation events; trusted Claude pages additionally attach `webContents.debugger` and send `Emulation.setTimezoneOverride` to cover workers and future frames.
- **Trilingual settings page** (Simplified Chinese / Traditional Chinese / English): master switch, per-channel switches, record switch, spoofed time zone selector (60 common IANA zones; any valid IANA name can be written in the settings file), hook status chips, traffic log filterable by channel / blocked / allowed, one-click permanent block, clear log.
- **RPC**: `getState`, `setEnabled`, `setChannel`, `setObserve`, `blockAllNow`, `setTimezone`, `clearLog`.
- **Stable fake identity**: `fakeMachineGuid` and `fakeDeviceId` are derived with SHA-256 from Claude's install id (`userData/ant-did`, with a `%LOCALAPPDATA%\Claude-3p\ant-did` fallback in 3p mode). They stay stable across restarts of the same install and are unrelated to the real values.
- **Native-looking wrappers**: wrapped `readWindowsProxySetting` / `readRegistryValues` / `os.cpus` / `os.hostname` keep the original `name`, `length`, `toString()` source text, `util.inspect` output and `util.types.isProxy(...) === false`; no marker property is added.

## Comparison with the official Anti Check

The official built-in [Anti Check](LiteLoaderCC/builtin-plugins/anti-check/README.en.md) (`anti-check`, 1.11.4 in this snapshot) is about **viewing and mocking Claude's device checks** (`device_check_token` / `umber-finch`): it rewrites the outer facts `d1..d226`, inner native query results and given context according to a profile so the device check sees a "natural" hardware/region profile, and can rewrite CLI telemetry profile fields through the Claude Code CLI proxy. Its `antiBlock` is off by default (a new install passes through), and its `net.fetch` hook only matches URLs whose pathname ends with `/device_check_token`.

Privacy Guard is about **permanently blocking telemetry channels by default and spoofing the local information Claude Desktop can read**. It does not mock `umber-finch` device checks (that module was removed from the client in 20.3155.2, which is why Anti Check's panel shows the worker as `not patched`). Both plugins can be installed and enabled together without conflict.

| Capability | Privacy Guard (this plugin) | Official Anti Check |
| --- | --- | --- |
| Core purpose | Permanently block telemetry/auxiliary outbound channels, spoof local info and request headers, visualize traffic | Show and mock `device_check_token` / `umber-finch` device checks, generate natural hardware profiles; optional CLI telemetry rewriting |
| Default state | **Blocks all 10 channels by default** (written to `plugin-host.json` on first start) | Off by default (`antiBlock: false`, passthrough on a new install; enabling it generates a random profile) |
| Telemetry channel blocking (event logging, RUM, crash, updater, favicons, dictation, OTLP, web analytics, …) | ✅ 10 independently switchable channels, all on by default, answered locally at the Electron network layer with synthetic responses | ❌ Does not block these channels; CLI rewriting only adjusts profile fields of `/api/event_logging/v2/batch` and `/v1/messages` forwarded through the `network-inspector` CLI proxy — it does not stop them being sent |
| Traffic viewer / log | ✅ Built-in in-memory log (newest 300: time, source, method, URL, channel, blocked/allowed, status, request bytes, masked headers, body preview, local call return values), filterable by channel/status | ❌ No general traffic view; the panel only shows the last observed value of each device-check field ("passthrough" values) |
| One-click permanent block | ✅ GUI **Block all telemetry permanently** writes the file and applies immediately | ❌ No (only the Anti-block master switch) |
| Windows system proxy probe spoofing | ✅ Intercepts `claude-native.readWindowsProxySetting` and returns `{autoDetect:false, pacAddress:false, fixed:false}` — the same value as the official "no proxy detected" result (`proxy_setting: "none"`) — with function disguise | ❌ Does not intercept the system proxy probe; only exposes `b` (resolveProxy string) as a mockable device-check given field, `DIRECT` by default |
| System time zone spoofing | ✅ Main process `process.env.TZ` + `Intl.DateTimeFormat` (inherited by child processes), renderer main frame / subframes / workers (preload + CDP `Emulation.setTimezoneOverride`), `anthropic-client-timezone` header; switchable live in the GUI without changing Windows' time zone | ⚠️ Only the device-check field `d21` (outer facts) and time zone presets in random profiles; does not change main-process `Date`/`Intl`, renderer, workers or request-header time zone |
| Local identifier spoofing scope | ✅ Global hooks: `claude-native.readRegistryValues` (`MachineGuid` and `BuildLabEx/UBR/EditionID/CurrentBuild/DisplayVersion/ProductName/InstallationType`), `os.cpus()` model, `os.hostname()`; allowed Anthropic requests replace `anthropic-client-total-memory-gb` / `device-class` / `os-version` / `timezone` / `anthropic-device-id`; updater checks replace `device_id` and `os_version` | ⚠️ Device-check paths only: outer facts, inner query results and given (including d39 software P-384 proof); does not hook `node:os`, does not change `os.hostname()`, does not replace device headers on ordinary requests |
| Network entry points covered | `net.fetch`, Node `globalThis.fetch`, `net.request`, `net.WebSocket`, `session.webRequest`, `crashReporter.start`, environment variables | `net.fetch` (only `/device_check_token`), `utilityProcess.fork` (injects a hook for `umberFinchAsk` into the heavy-work worker), main-process hardware key calls (only `umber-finch` aliases); CLI rewriting needs the `network-inspector` proxy |
| Random hardware/region profile generation | ❌ Not provided (fixed generic spoof values: Windows 10 22H2 19045, 8 GB, `Generic x64 Processor`, `DESKTOP-8H2K4Q1`) | ✅ 247 CPUs / 409 motherboards / 99 GPUs candidate tables matched by socket/tier/driver; region preferences (US/GB/CA/AU/DE/FR/JP/KR/TW), hardware tiers, display layouts; natural encoders for 153 known inner native queries |
| Claude Code CLI rewriting | ⚠️ Only disables child-process telemetry through environment variables (`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING`); does not rewrite CLI request bodies | ✅ `cli-transform.cjs` (through the `network-inspector` proxy) rewrites process/env/tengu_init/flags/permissions/paths in `/api/event_logging/v2/batch` and `/v1/messages`, keeping `device_id/rh/session_id/account_uuid` |
| One-time cache / cached hostname cleanup | ✅ Ships `tools/cleanup-caches.cjs` (clears Chromium/Electron caches, local Sentry cache and logs, and removes the cached `remoteToolsDeviceName` from `claude_desktop_config.json`) | ❌ None |
| Best for | Keeping Claude Desktop from sending telemetry/identifiers and seeing what it sends | Making device checks look like another natural computer (anti-block / anti-detection) |

**In one sentence**: Anti Check cares about *what Claude's device checks see*; Privacy Guard cares about *what Claude can still send out and what real local information it can read*. They are complementary — enable both: Privacy Guard blocks and spoofs, Anti Check handles the device-check profile.

## The ten blocked channels

| Channel (`channels.*`) | Target | Default |
| --- | --- | --- |
| `eventLogging` | `POST */api/event_logging/*` (renderer and main process), plus `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1` for child processes | Block |
| `rum` | `POST /api/v2/rum`, Datadog collectors `browser-intake-*.datadoghq.*`, `*.ddog-gov.com` | Block |
| `crash` | `POST */api/landfill/*`, `*.sentry.io` / `sentry.invalid`, and native crash uploads via `crashReporter.start` (`uploadToServer:false`) | Block |
| `updater` | `*/api/desktop/*/*/update` and `/api/desktop/linux/*` on Anthropic hosts; Core downloads from `downloads.claude.ai` (model catalog, VM/CLI bundle) are not blocked. When this channel is unblocked but `deviceInfo` is on, allowed update checks still replace `device_id` with the fake UUID and `os_version` with `10.0.19045` | Block |
| `favicons` | `www.google.com/s2/favicons`, `*.gstatic.com/faviconV2` | Block |
| `dictation` | `*/api/ws/speech_to_text/voice_stream` (WebSocket audio stream) and `/v1/desktop/dictation/ticket` | Block |
| `otlp` | `POST /v1/desktop/otlp/*`, plus `/v1/logs`, `/v1/traces`, `/v1/metrics` on any host (covers a custom organization `otlpEndpoint`) | Block |
| `systemProxy` | `claude-native` `readWindowsProxySetting` system proxy probe returns `{autoDetect:false, pacAddress:false, fixed:false}` → the startup performance event records `proxy_setting: "none"` (no proxy detected) | Block + spoof |
| `analytics` | `/api/mojito/v1`, `/api/organizations/*/experiences/track`, `/api/frame/track`, `/api/frame/telemetry`, `/claudeai-rpc/*ClientMetricsService/ReportMetrics`, `/v1/desktop/diagnostic_counts` | Block |
| `deviceInfo` | Local identifier spoofing: `readRegistryValues` (MachineGuid + Windows version fields), `os.cpus()` model, `os.hostname()`, device headers, updater fields, optional time zone spoofing | Spoof |

## Traffic viewer and one-click permanent block

- The settings page (Claude → Settings → LiteLoaderCC → Privacy Guard) shows the **newest 300** requests to Anthropic domains (`claude.ai`, `claude.com`, `anthropic.com`, `claudeusercontent.com`), the third-party collectors (Datadog, Sentry, Google favicons), the updater / dictation / OTLP / analytics endpoints, and local `claude-native` / `node:os` calls. Other hosts and the local inference gateway (`127.0.0.1`) are not recorded.
- Each row has: time, source (`net.fetch` / `global fetch (undici)` / `net.request` / `net.WebSocket` / `webRequest` / `crashReporter.start` / `claude-native` / `node os`), method, URL, channel, blocked/allowed, status, request bytes, response bytes, **masked headers** (`authorization` / `cookie` / `api-key` / `token` / `secret` / `anthropic-device-id` are shown as `•••`; a `Bearer xxx` value keeps its scheme as `Bearer •••`), a request body preview of up to 4000 characters, error and note (local calls show their return value).
- Filter by all / blocked / allowed / channel. The log lives only in main-process memory, clears on restart and is never sent anywhere.
- **Block all telemetry permanently** sets `enabled: true` and every channel to `true` and writes `plugin-host.json`; the setting is applied again on every start.

## Device info spoofing and time zone spoofing

While `deviceInfo` is on (the default):

- **Registry**: `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` returns a stable fake GUID derived from the install id; `SOFTWARE\Microsoft\Windows NT\CurrentVersion` returns generic Windows 10 22H2 values (`BuildLabEx=19045.1.amd64fre.vb_release.191206-1406`, `UBR=3803`, `EditionID=Professional`, `CurrentBuild=19045`, `DisplayVersion=22H2`, `ProductName=Windows 10 Pro`, `InstallationType=Client`). Unmatched registry reads pass through; mixed calls keep their order and key casing.
- **CPU / hostname**: every `os.cpus()` entry's `model` becomes `Generic x64 Processor` (core count, speed and times kept); `os.hostname()` returns `DESKTOP-8H2K4Q1` (including `String(os.hostname)` and `withoutStackTrace`).
- **Request headers**: allowed Anthropic requests replace `anthropic-client-total-memory-gb` → `8`, `anthropic-client-device-class` → `8`, `anthropic-client-os-version` → `10.0.19045`, `anthropic-client-timezone` → the selected zone and `anthropic-device-id` → the stable fake UUID. Version, platform, capabilities and authorization headers stay unchanged.
- **Time zone** (GUI **Spoofed time zone**, default `UTC`, 60 common IANA zones offered; any valid IANA name can be set in `plugin-host.json`):
  - Main process: `process.env.TZ` is set to the selected zone (takes effect immediately in Node/Electron and is inherited by Claude Code and other child processes); `Intl.DateTimeFormat` is wrapped in a Proxy that injects the selected zone when no explicit `timeZone` is given, and supports live switching.
  - Renderer: the main-frame preload injects a `Date` / `Intl` main-world override before page scripts; subframes receive it through `frame-created` and navigation events; trusted Claude pages (`https://claude.ai`, `https://claude.com`, `app://localhost`, `claude-ui://bundle`) additionally attach the debugger and send `Emulation.setTimezoneOverride`, natively covering workers and future frames (if another debugger client is attached, CDP is skipped without affecting the main-frame/subframe injection).
  - Turning `deviceInfo` off restores the real zone in the main process and renderer and stops replacing `anthropic-client-timezone`.
  - Switching the zone **never changes Windows' actual time zone or system clock**.
- **Left untouched**: native diagnostic probes (`read_process_footprints`, `read_thread_waits`, `read_busy_threads`, `read_main_thread_stack`, `read_main_thread_modules`) and `process.getSystemVersion()` / `os.release()` / memory / GPU queries stay real because Claude uses them functionally; Chromium's own proxy routing and the `HTTPS_PROXY` etc. passed to Claude Code are unchanged.

Field-by-field details, disguise behavior and implementation notes are in [TECHNICAL.md](TECHNICAL.md).

## Install and use

### Option 1: through LiteLoaderCC (recommended)

1. Get the LiteLoaderCC installer (this repository's [`LiteLoaderCC/`](LiteLoaderCC/) is the fork source; official installers and Releases are at [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC)).
2. Use the installer to inject the LiteLoaderCC loader into Claude Desktop and start Claude. This fork bundles `privacy-guard`, and the installer writes it into the plugin directory (default `<data root>/plugins/privacy-guard`; on Windows non-portable default `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`).
3. Open Claude → Settings → **LiteLoaderCC** → **Privacy Guard** in the sidebar. All channels are already blocked by default.

### Option 2: copy into the plugin directory

Copy the plugin files from the repository root (`plugin.json`, `main.cjs`, `logic.cjs`, `hooks.cjs`, `renderer.js`, `timezone-mainworld.js`, `timezone-preload.cjs`, `icon.svg`) into a `privacy-guard/` folder inside LiteLoaderCC's plugin directory (default `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`, or the directory set by `CLAUDE_PLUGIN_HOME` / `pluginHome` in `settings.json`), then fully quit and reopen Claude.

> The plugin is loaded by LiteLoaderCC in Claude's main process at startup; restart Claude after adding or updating plugins. The plugin version is in `plugin.json` (currently `1.5.0`).

### Settings storage

Settings are stored under the `privacy-guard` key of the plugin host's `plugins/plugin-host.json`, written atomically by `ctx.setSettings`:

```json
{
  "enabled": true,
  "observe": true,
  "channels": {
    "eventLogging": true, "rum": true, "crash": true,
    "updater": true, "favicons": true, "dictation": true, "otlp": true,
    "systemProxy": true, "analytics": true, "deviceInfo": true
  },
  "timezone": "UTC"
}
```

- `enabled`: master blocking switch; off passes everything through.
- `channels.*`: per-channel switches.
- `observe`: whether to record Claude/Anthropic traffic (memory only).
- `timezone`: IANA zone used by the time zone spoof while `deviceInfo` is on (default `UTC`).

## Repository layout

| Path | Contents |
| --- | --- |
| `plugin.json`, `main.cjs`, `logic.cjs`, `hooks.cjs`, `renderer.js`, `timezone-mainworld.js`, `timezone-preload.cjs`, `icon.svg` | The Privacy Guard plugin itself (usable directly as a plugin directory) |
| `TECHNICAL.md` | Plugin technical documentation (each channel, hook, disguise, settings shape and files) |
| `docs/desktop-privacy-audit-20.3155.2.zh-CN.md` | Claude Desktop privacy audit and Privacy Guard 1.0–1.5 implementation/verification record (sanitized, Chinese) |
| `docs/privacy-guard-ui.png` | Settings page screenshot from the renderer test |
| `tests/privacy-guard.test.cjs` | Plain Node unit tests (33 checks, no external dependencies) |
| `tests/electron/` | Electron 41 integration test (57 checks) and renderer test (30 checks) |
| `tools/cleanup-caches.cjs` | One-time cache and cached-hostname cleanup script (`--dry-run`, `--report <file>`) |
| `LiteLoaderCC/` | LiteLoaderCC fork source snapshot: `loader/`, `installer/`, `builtin-plugins/{privacy-guard,anti-check,liteloader-home}`, `docs/`, `tests/`, `site/`, `android/`, `lab/` (no installer build outputs or installer zip) |

## Tests

From the repository root (Node.js 24+):

```bash
node --test tests/privacy-guard.test.cjs
```

Electron integration and renderer tests (Electron 41+; Windows example):

```bash
electron tests/electron
electron tests/electron/renderer-app
```

- Unit tests: **33/33 pass** (settings normalization and migration, URL classification/decisions, fetch / net.request / WebSocket / webRequest / crashReporter / env / claude-native / node:os hooks, device headers and updater URL, time zone hook and `anthropic-client-timezone`, log masking and preview).
- Electron 41.2.1 integration test: **57/57 pass** (in a real Electron main process: `net.fetch` / `global fetch` / `net.request` / `webRequest` / WebSocket / `crashReporter` / fake `claude-native` addon / `node:os`; main-process and renderer main-frame/subframe time zones, live switching, `deviceInfo` off restoring the real zone, `blockAllNow` keeping the zone).
- Renderer test: **30/30 pass** (real Chromium renderer: three languages, 12 switches, time zone selector, hook chips, log rows and masked details, filter, clear, one-click permanent block).

Fork tests inside `LiteLoaderCC/`:

```bash
cd LiteLoaderCC
node --test tests/*.test.cjs
```

## Tool: one-time cache cleanup

`tools/cleanup-caches.cjs` clears local caches and the cached real hostname while Claude Desktop is closed (optional; blocking works without it):

```bash
node tools/cleanup-caches.cjs --dry-run
node tools/cleanup-caches.cjs
```

- Clears Chromium/Electron caches in both profile directories (`%LOCALAPPDATA%\Claude-3p` and `%LOCALAPPDATA%\Claude-Data\*`: Cache, Code Cache, GPUCache, GPUPersistentCache, Dawn*, GrShaderCache, ShaderCache, Shared Dictionary, DIPS, Session Storage, blob_storage, WebStorage, Extension State, VideoDecodeStats, shared_proto_db, fcache, declarative_performance_observer.db*), Crashpad, model-catalog, local Sentry cache and old logs.
- Removes `preferences.remoteToolsDeviceName` from both `claude_desktop_config.json` files (the real computer name cached by older versions before the `os.hostname` spoof took effect).
- **Keeps** login state and user data: Network cookies, Local Storage, IndexedDB, session directories, `ant-did`, Claude Code binaries, etc.
- The report is written to `report.json` next to the script by default (or `--report <file>`).

## Documentation and audit records

- [TECHNICAL.md](TECHNICAL.md): Privacy Guard technical documentation (channel table, hooks, disguise, time zone mechanism, settings shape).
- [docs/desktop-privacy-audit-20.3155.2.zh-CN.md](docs/desktop-privacy-audit-20.3155.2.zh-CN.md): Claude Desktop 20.3155.2 privacy audit, 20.10192.0.0 re-check, and the implementation, tests and real-restart verification of every Privacy Guard version from 1.0 to 1.5 (local identifiers sanitized; Chinese).
- [LiteLoaderCC/docs/](LiteLoaderCC/docs/): upstream privacy guide ([desktop-privacy-guide.md](LiteLoaderCC/docs/desktop-privacy-guide.md)), static technical analysis ([claude-desktop-risk-control.md](LiteLoaderCC/docs/claude-desktop-risk-control.md)), the umber-finch device check report ([device-check-umber-finch-conclusions.md](LiteLoaderCC/docs/device-check-umber-finch-conclusions.md)) and the field reference.
- [LiteLoaderCC/loader/plugin-host/README.en.md](LiteLoaderCC/loader/plugin-host/README.en.md): LiteLoaderCC plugin development guide (plugin API, settings page, RPC, release and updates).

## Limitations and notes

- This is an unofficial project, not affiliated with Anthropic. Changing what the client reports may violate the terms of service; no anti-ban guarantee is made.
- Privacy Guard intercepts Claude Desktop's Electron main-process network paths and local read interfaces. Network requests made by the Claude Code CLI when run directly in a terminal are not intercepted by this plugin (only its non-essential telemetry is disabled through environment variables; CLI request-body rewriting is the job of Anti Check + Network Inspector).
- Native diagnostic probes and `process.getSystemVersion()` / `os.release()` / memory / GPU / `os.userInfo()` / `homedir()` / network interfaces stay real because Claude uses them functionally; untrusted pages or workers without CDP inherit the `TZ` environment from startup.
- The traffic log is memory-only (newest 300); body previews are capped at 4000 characters; sensitive headers are shown as `•••`.
- The plugin requires the LiteLoaderCC plugin host API (`ctx.getSettings` / `ctx.setSettings` / `ctx.rpc` / `ctx.log` / `ctx.onReady` / `ctx.dir`) and Electron's main-process APIs.

## License

[AGPL-3.0 + No-Claude Addendum](LICENSE) (same as upstream LiteLoaderCC). Claude code snippets quoted in `docs/`, `android/` and `LiteLoaderCC/lab/` for analysis remain copyright Anthropic and are not covered by this license. Claude is a trademark of Anthropic.
