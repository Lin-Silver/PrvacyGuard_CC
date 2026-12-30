# Privacy Guard

LiteLoaderCC plugin for Claude Desktop. It blocks Claude Desktop's telemetry
and auxiliary outbound channels and shows every request the app sends to
Claude/Anthropic hosts and those channels, with one-click permanent blocking.

## What it blocks (default: on)

| Channel | Endpoints | Toggle |
| --- | --- | --- |
| Event logging | `POST */api/event_logging/*` (renderer and main process), plus `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DISABLE_TELEMETRY`, `DISABLE_ERROR_REPORTING` for child processes | `channels.eventLogging` |
| Datadog RUM | `POST /api/v2/rum`, `browser-intake-*.datadoghq.*`, `*.ddog-gov.com` | `channels.rum` |
| Crash & error reports | `POST */api/landfill/*`, `*.sentry.io`, native crash uploads via `crashReporter.start` | `channels.crash` |
| Auto-update feed | `*/api/desktop/*/*/update` on Anthropic hosts (`api.anthropic.com`, `releases.claude.com`) and `/api/desktop/linux/*`. Core downloads from `downloads.claude.ai` (model catalog, VM/CLI bundle) are not blocked | `channels.updater` |
| Connector favicons | `www.google.com/s2/favicons`, `*.gstatic.com/faviconV2` | `channels.favicons` |
| Dictation / speech-to-text | `*/api/ws/speech_to_text/voice_stream` (WebSocket audio stream) and `/v1/desktop/dictation/ticket` | `channels.dictation` |
| OTLP event export | `POST /v1/desktop/otlp/*` | `channels.otlp` |
| Windows system proxy probe | `claude-native` addon `readWindowsProxySetting` (WinHTTP/WinINet proxy detection returning `{autoDetect, pacAddress, fixed}`; reported as `proxy_setting` in the `desktop_app_startup_perf` event). Blocked calls resolve to `{autoDetect:false, pacAddress:false, fixed:false}` so the event records `proxy_setting: "none"` (no proxy detected) | `channels.systemProxy` |
| Web/UI product analytics | `/api/mojito/v1`, `/api/organizations/*/experiences/track`, `/api/frame/track`, `/api/frame/telemetry`, `/claudeai-rpc/*ClientMetricsService/ReportMetrics` (site loads, captcha outcomes), `/v1/desktop/diagnostic_counts` | `channels.analytics` |
| Local device info spoofing | `claude-native` addon `readRegistryValues` for `MachineGuid` and `SOFTWARE\Microsoft\Windows NT\CurrentVersion` (`BuildLabEx`, `UBR`, `EditionID`, `CurrentBuild`, `DisplayVersion`, `ProductName`, `InstallationType`), `os.cpus()` CPU model and `os.hostname()`, the selectable spoofed time zone (main process, renderer frames/workers, `anthropic-client-timezone`), the identifying Anthropic request headers and updater query fields | `channels.deviceInfo` |
| Claude Code CLI telemetry | Every Claude Code process Claude Desktop starts (main-process `child_process.spawn`/`spawnSync` and `cli-spawn-host` spawn messages) gets the telemetry-off environment, and the host process environment carries the same switches; see [Claude Code CLI](#claude-code-cli) | `channels.claudeCode` |

Hooks: `electron.net.fetch`, `globalThis.fetch` (Node/undici fetch in the
main process), `electron.net.request`,
`electron.net.WebSocket` (dictation stream), `electron.crashReporter.start`,
the `claude-native` native addon exports (`readWindowsProxySetting` /
`read_windows_proxy_setting` and `readRegistryValues` /
`read_registry_values`, wrapped on cached exports and on `Module._load`),
the `node:os` module (`os.cpus`, `os.hostname`), `session.webRequest`
dispatchers registered eagerly on every session (composed with Claude's own
listeners), telemetry environment switches for child processes, and
`child_process.spawn` / `child_process.spawnSync` plus the
`MessageChannelMain` port `postMessage` for Claude Code spawns.

OTLP export also covers collector-style paths `/v1/logs`, `/v1/traces` and
`/v1/metrics` on any host, so an organization-managed custom `otlpEndpoint`
is blocked too.

The system proxy hook only stops the telemetry probe: a blocked call resolves
to `{autoDetect:false, pacAddress:false, fixed:false}` in the addon's result
shape (plain object, same key order, descriptors and boolean types as the
native binding; resolved through a real Promise), so `readLaunchProxySetting()`
maps it to `"none"` and the startup event reports `proxy_setting: "none"` (no
proxy detected) instead of the real mode. The export is wrapped with a Proxy
over the native binding, so `typeof`, `name`, `length`, own property names,
descriptor flags, `util.inspect(fn)` and `String(fn)` / `fn.toString()` stay
identical, `fn.toString === Function.prototype.toString`, and no marker
property is added to the addon. The remaining observable traces are disguised
too: `Function.prototype.toString.call(fn)` returns the binding's own
`function readWindowsProxySetting() { [native code] }` text, and
`util.types.isProxy(fn)` returns `false`. Both patches are scoped to the
wrapped probe and delegate everything else unchanged. The returned value is
recorded in the log entry (`Returned value` / `返回值`) and shown in the
settings page details. Chromium's own proxy resolution (routing, preconnect
timing) and the proxy settings passed to Claude Code child processes
(`HTTPS_PROXY` etc.) are not changed, otherwise networking and the local
gateway would break.

### Claude Code CLI

Claude Code is a separate executable (Bun standalone) with its own network
stack, so the Electron network hooks above cannot see it. While
`channels.claudeCode` is on (default), the plugin instead turns its telemetry
off through the environment switches Claude Code reads:

| Switch | Turns off |
| --- | --- |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` | All non-essential traffic: first-party event logging, Datadog events, metrics, GrowthBook, error reporting, session sharing, `/feedback`, bootstrap, auto-update |
| `DISABLE_TELEMETRY=1`, `DO_NOT_TRACK=1` | First-party events, Datadog events, metrics, GrowthBook |
| `DISABLE_ERROR_REPORTING=1` | Datadog error reports |
| `DISABLE_GROWTHBOOK=1` | GrowthBook feature-flag evaluation |
| `DISABLE_AUTOUPDATER=1` | Claude Code's own auto-update checks |
| `CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`, `DISABLE_FEEDBACK_COMMAND=1` | Feedback survey and `/feedback` command |

How it is applied:

- `child_process.spawn` and `child_process.spawnSync` are wrapped; a spawn
  whose program is `claude.exe` (or `claude` on macOS/Linux) gets a copy of its
  `env` with every switch set to `1`, dropping earlier spellings of the same
  name (Windows names are case-insensitive). Other programs, and the Claude
  Desktop app itself (`process.execPath`), pass through untouched.
- Claude Desktop also starts Claude Code through its `cli-spawn-host` utility
  process: the spawn `{type: "spawn", command, args, cwd, env}` is sent over a
  `MessageChannelMain` port. The port prototype's `postMessage` is wrapped and
  rewrites `message.env` the same way; the original message object is not
  mutated.
- The host process environment (`process.env`) carries the same switches while
  the channel is on, so utility processes and other children inherit them.
- Each patched spawn is recorded in the log as source `Claude Code spawn`
  (`cli://claude-code/env`, channel `Claude Code CLI`, blocked) with the
  injected switch values as the body preview. Turning the channel off restores
  the host environment and logs one `OFF` entry noting that Claude Code
  processes already running keep their environment until restarted.

What it does not change: the model requests themselves and the data they carry
(`metadata.user_id` with `device_id`/`account_uuid`/`session_id`, working
directory, git status, account email), which Claude Code cannot turn off, and
Claude Code started directly from a terminal (not a child of Claude Desktop).

The proxy fields Claude sends are coarse: `proxy_setting` is only the mode
(`none` / `fixed` / `auto_detect` / `pac_address` / combinations; `none` means
no proxy configured), and `proxy_direct` / `proxy_lookup_outcome` /
`proxy_answered_ms` come from Chromium's `resolveProxy` as a boolean direct /
proxied / failed / pending outcome and its timing. The proxy host, port or PAC
string is never put into any telemetry field. The only place it appears is a
local log line (`[CCD] Resolved system proxy for Code sessions: <url>`) when a
Claude Code session asks for the system proxy; that line is not sent anywhere
and has not occurred on this machine.

Update feed requests carry `device_id`, app version and OS version, which is
why the default block covers them; the privacy settings page of Claude
Desktop labels the same endpoint under “Auto-updates”. When the updater
channel is left unblocked while `deviceInfo` is on, allowed checks keep
`version` / `maxVersion`, replace `device_id` with the same stable fake UUID
used for `anthropic-device-id` (the endpoint rejects requests without a
`device_id`) and report `os_version` `10.0.19045`.

The device info hook answers local identifier reads with generic values while
`channels.deviceInfo` is on:

- `claude-native` `readRegistryValues`: `HKLM\SOFTWARE\Microsoft\Cryptography`
  `MachineGuid` returns a stable fake GUID derived from the app's install id
  (`userData/ant-did`, or `%LOCALAPPDATA%\Claude-3p\ant-did` in 3p mode);
  `SOFTWARE\Microsoft\Windows NT\CurrentVersion` returns
  `BuildLabEx` `19045.1.amd64fre.vb_release.191206-1406`, `UBR` `3803`,
  `EditionID` `Professional`, `CurrentBuild` `19045`, `DisplayVersion` `22H2`,
  `ProductName` `Windows 10 Pro`, `InstallationType` `Client`. Only matching
  items are spoofed; other registry reads (policies, installed updates, themes)
  still reach the real addon, mixed calls keep their order, the result keeps
  the addon's `{key, value}` shape and key casing, and invalid input still
  throws the addon's own error. The wrapper uses the same Proxy disguise as the
  proxy probe.
- `os.cpus()`: every CPU's `model` becomes `Generic x64 Processor`; core
  count, `speed` and `times` are kept. `os.hostname()` returns
  `DESKTOP-8H2K4Q1` (including `String(os.hostname)` and
  `os.hostname.withoutStackTrace`). Both wrappers keep the original function's
  `name`, `length`, source text and `util.types.isProxy(fn) === false`.
- Allowed requests to Anthropic hosts replace `anthropic-client-total-memory-gb`
  with `8`, `anthropic-client-device-class` with `8`,
  `anthropic-client-os-version` with `10.0.19045`,
  `anthropic-client-timezone` with the selected spoofed zone and
  `anthropic-device-id` with a stable fake UUID derived from the install id.
  App version, platform, capabilities and authorization headers are kept. Allowed update
  checks replace `device_id` with the same fake UUID and `os_version` with
  `10.0.19045`. The log entry
  shows the scrubbed headers and a note listing the replaced names.

### Time zone spoofing

The settings page has a **Spoofed time zone** selector (default `UTC`, any
valid IANA zone from `plugin-host.json`, common choices listed in the GUI).
Changing it never changes Windows' actual time zone or clock; it only changes
what Claude Desktop sees while `channels.deviceInfo` is on:

- Main process: `process.env.TZ` is set to the selected zone, so `Date`,
  `toLocale*`, new `Intl.DateTimeFormat` formatters and child processes
  (`TZ` inherited by Claude Code / helpers) use it; `Intl.DateTimeFormat` is
  also wrapped so formatters without an explicit `timeZone` use the selected
  zone and a live switch takes effect immediately.
- Renderer pages: the preload script injects `Date` / `Intl` overrides into
  the main world synchronously before page scripts run; `frame-created` /
  frame navigation hooks inject the same overrides into subframes; on trusted
  Claude pages (`https://claude.ai`, `https://claude.com`, `app://localhost`,
  `claude-ui://bundle`) the plugin also attaches Electron's debugger and sends
  `Emulation.setTimezoneOverride` after load, which natively covers workers
  and future frames too. The debugger is skipped if another client is already
  attached.
- Outbound requests: `anthropic-client-timezone` is replaced with the selected
  zone on allowed Anthropic requests (fetch / net.request, including
  `setHeader`).
- Turning `channels.deviceInfo` off restores the real zone in the main process,
  renderer override and header handling.

The override makes `Intl.DateTimeFormat().resolvedOptions().timeZone`,
`new Date().getTimezoneOffset()`, `Date` local getters/setters/constructors,
`Date.parse` for local ISO date-times, `toString` / `toTimeString` /
`toDateString` and `toLocale*` report the selected zone. Workers in non-CDP
pages inherit the process `TZ` environment from startup (already a fake zone
when the plugin starts).

Native diagnostic probes (`read_process_footprints`, `read_thread_waits`,
`read_busy_threads`, `read_main_thread_stack`, `read_main_thread_modules`)
and `process.getSystemVersion()` / `os.release()` / memory / GPU queries are
intentionally left untouched because Claude uses them functionally.

## Viewing traffic

The plugin's settings page (LiteLoaderCC → Privacy Guard) shows the newest 300
requests in memory (newest first): time, method, host/path, blocked/allowed,
status code, request body size, and per-row details with redacted headers and
a capped request-body preview. Filter by all / blocked / allowed / channel.

Only requests to Anthropic domains (`claude.ai`, `claude.com`, `anthropic.com`,
`claudeusercontent.com`), the third-party collectors above (Datadog, Sentry,
Google favicons), the update, dictation, OTLP and analytics endpoints, and the
local `claude-native` / `node:os` calls (system proxy probe, registry and
CPU/hostname reads) are recorded. Other hosts and the local
inference gateway (`127.0.0.1`) are untouched and not logged unless their URL
carries one of these endpoints. The log is memory-only and clears on restart.

## Permanent settings

Settings are stored by the plugin host in `plugins/plugin-host.json` under the
`privacy-guard` key and are written atomically (`ctx.setSettings`). Defaults
are "block everything + record", so a fresh install is protected before the
user clicks anything. Settings saved by earlier versions (1.0.0 three channels,
1.1.0 seven channels, 1.2.0 eight channels, 1.3.x nine channels, 1.4.x
without a time zone, 1.5.x without `claudeCode`) are re-defaulted in place on
the next start: missing channel switches default to on and a missing time zone
defaults to `UTC`.
The primary
button **Block all telemetry permanently** sets `enabled: true` and every
channel to `true` and saves the file again. The plugin never needs to edit
Claude's own config (`disableEssentialTelemetry` etc.), so updates of Claude
cannot silently turn the block off.

## Settings shape

```json
{
  "enabled": true,
  "observe": true,
  "channels": {
    "eventLogging": true, "rum": true, "crash": true,
    "updater": true, "favicons": true, "dictation": true, "otlp": true,
    "systemProxy": true, "analytics": true, "deviceInfo": true,
    "claudeCode": true
  },
  "timezone": "UTC"
}
```

- `enabled`: master blocking switch. Off = pass everything through.
- `channels.*`: per-channel blocking switch.
- `observe`: record Claude/Anthropic traffic for the page (does not send
  anything anywhere; ring buffer lives in main-process memory).
- `timezone`: IANA time zone used by the time zone spoof while `deviceInfo`
  is on (default `UTC`).

## Files

- `main.cjs`: plugin entry, settings, RPC, in-memory log ring buffer.
- `logic.cjs`: URL classification, settings normalization, filter/header helpers.
- `hooks.cjs`: Electron network (fetch / request / WebSocket) / claude-native addon / node:os / crashReporter / webRequest / env / Claude Code spawn / main-process timezone hooks.
- `timezone-mainworld.js`: self-contained `Date` / `Intl` time zone override injected into renderer main worlds.
- `timezone-preload.cjs`: main-frame preload that injects `timezone-mainworld.js` before page scripts and listens for live zone updates.
- `renderer.js`: settings page UI (en, zh-CN, zh-TW).
- `tests/privacy-guard.test.cjs` in the repository tests these pieces with
  plain Node.
