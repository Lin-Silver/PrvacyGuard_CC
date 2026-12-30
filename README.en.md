# Privacy Guard

A Claude Desktop privacy plugin built on the [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC) plugin framework (built-in plugin `privacy-guard`, version `1.6.0`). The [`LiteLoaderCC/`](LiteLoaderCC/) directory in this repository is the LiteLoaderCC fork source snapshot.

[简体中文](README.md) · **English**

<p align="center">
  <img src="docs/privacy-guard-ui.png" alt="Privacy Guard settings page" width="820">
</p>

The official built-in [Anti Check](https://github.com/LiteLoaderCC/LiteloaderCC-AntiCheck) plugin shows and mocks Claude's device checks (`device_check_token` / `umber-finch`, including the local info fields inside those checks). Privacy Guard adds the features Anti Check does not have; both plugins can run together.

## Features Anti Check does not have

| Feature | Details |
| --- | --- |
| Block 11 telemetry / auxiliary channels by default | Event logging, Datadog RUM, crash/Sentry, auto-update checks, Google connector favicons, dictation, OTLP, web product analytics, Claude Code CLI telemetry, etc.; answered locally at the Electron network layer with synthetic responses (Claude Code gets telemetry-off environment switches at spawn), each channel switchable, all on by default |
| Traffic viewer | In-memory log in the settings page (newest 300): time, source, URL, channel, blocked/allowed, status, masked headers, body preview; filter by channel/status |
| One-click permanent block | GUI button turns on the master switch and every channel and writes `plugin-host.json`; survives restarts and updates |
| Windows system proxy probe spoof | Intercepts `claude-native.readWindowsProxySetting` and returns `{autoDetect:false, pacAddress:false, fixed:false}`, the same result as the official "no proxy detected" (`proxy_setting: "none"`) |
| Global time zone spoof | Pick a zone in the GUI (default UTC, 60 common IANA zones) and it applies live: main process `TZ`/`Intl`, renderer main frame/subframes/workers, `anthropic-client-timezone` header; Windows' real time zone is not changed (Anti Check only changes the device-check field `d21`) |
| Runtime identifier spoofing outside device checks | Global hooks for `os.cpus()` model, `os.hostname()`, `readRegistryValues` (MachineGuid/Windows version), device headers on ordinary requests and updater `device_id`/`os_version` (Anti Check only rewrites the device-check path) |
| Claude Code CLI telemetry block | For every Claude Code process Claude Desktop starts (main-process `child_process.spawn` and `cli-spawn-host` messages), forces 8 telemetry-off switches into the spawn environment: `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DO_NOT_TRACK`, `DISABLE_ERROR_REPORTING`, `DISABLE_GROWTHBOOK`, `DISABLE_AUTOUPDATER`, `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY` and `DISABLE_FEEDBACK_COMMAND`, and sets them in the host process environment too; turns off event logging, Datadog events and errors, metrics, GrowthBook, auto-update, session sharing, `/feedback` and bootstrap (Anti Check only rewrites some telemetry fields inside the Network Inspector proxy and does not stop reporting; `claude` started directly in a terminal is not covered) |
| Cache and cached hostname cleanup | `tools/cleanup-caches.cjs` clears local caches once and removes the cached real computer name from `claude_desktop_config.json` |

## Install

- Use the LiteLoaderCC installer ([`LiteLoaderCC/`](LiteLoaderCC/) is the fork source), start Claude, then Settings → LiteLoaderCC → Privacy Guard.
- Or download the minimal portable archive `LiteLoaderCC-Installer-v1.6.0-windows-x64-portable.zip` (Windows x64, ~3.1 MB, unzip anywhere) from [Releases](https://github.com/Lin-Silver/PrvacyGuard_CC/releases) and double-click `reinject-claude.bat`: it detects Claude Desktop, closes it, injects LiteLoaderCC, removes the auto-repair scheduled task and restarts Claude (asks for administrator; no installation needed, data stays in the `LiteLoaderCC\` folder next to the unzipped files).
- Or copy the root plugin files (`plugin.json`, `main.cjs`, `logic.cjs`, `hooks.cjs`, `renderer.js`, `timezone-mainworld.js`, `timezone-preload.cjs`, `icon.svg`) into `privacy-guard/` inside LiteLoaderCC's plugin directory (default `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`) and restart Claude.

Settings live under the `privacy-guard` key of `plugins/plugin-host.json` (`enabled`, `observe`, `channels`, `timezone`). See [TECHNICAL.md](TECHNICAL.md).

## Layout and tests

| Path | Contents |
| --- | --- |
| Root plugin files | Privacy Guard plugin (1.6.0) |
| `TECHNICAL.md`, `docs/` | Technical docs, sanitized audit record and settings page screenshot |
| `tests/` | Node unit tests (38), Electron integration tests (63), renderer tests (32) |
| `tools/cleanup-caches.cjs` | One-time cache cleanup |
| `LiteLoaderCC/` | LiteLoaderCC fork source snapshot (loader, installer source, built-in plugins, docs, tests, …) |

```bash
node --test tests/privacy-guard.test.cjs          # 38/38
electron tests/electron                           # 63/63
electron tests/electron/renderer-app              # 32/32
cd LiteLoaderCC && node --test tests/*.test.cjs   # 61 pass, 1 skipped
```

## Limitations and license

- Unofficial project, not affiliated with Anthropic; changing client reporting may violate the terms of service.
- Claude Code CLI telemetry is turned off through spawn environment switches; model requests themselves (`device_id`, `session_id`, working directory, git status, etc.) are not changed, and `claude` started directly in a terminal is not covered by this plugin.
- License: [AGPL-3.0 + No-Claude Addendum](LICENSE).
