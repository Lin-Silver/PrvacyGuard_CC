# Privacy Guard（隐私守卫）

**基于 [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC) 插件框架构建的 Claude Desktop 隐私拦截与伪装插件。**

Privacy Guard 是 LiteLoaderCC 的内置插件（插件 ID `privacy-guard`，当前版本 `1.5.0`）。它把 Claude Desktop 发往 Claude / Anthropic 及第三方采集器的遥测与辅助外发通道在 Electron 网络层永久拦截，在插件设置页实时展示发往 Claude / Anthropic 的流量，并对本机设备标识、系统代理探测结果、设备请求头与系统时区进行伪装。

- **LiteLoaderCC 是基础框架**：Privacy Guard 依赖 LiteLoaderCC 的插件宿主（`loader/plugin-host`）加载插件、提供设置持久化（`plugins/plugin-host.json`）、RPC 与设置页桥接，并通过 LiteLoaderCC 的插件目录（默认 `<数据根>/plugins/privacy-guard`）被 Claude Desktop 主进程加载。本仓库的 [`LiteLoaderCC/`](LiteLoaderCC/) 子目录是本项目使用的 **LiteLoaderCC 分支源码快照**（含 `privacy-guard`、`anti-check`、`liteloader-home` 三个内置插件以及便携数据根、Patch Keeper 自动修复、插件/加载器热更新等改动）。
- **官方 Anti Check 是另一个内置插件**（`builtin-plugins/anti-check`，上游 `LiteLoaderCC/LiteloaderCC-AntiCheck`），用于展示和 mock Claude 的设备检查（`device_check_token` / `umber-finch`）。两者定位不同、可以同时启用；下方给出逐项对比。

<p align="center">
  <img src="docs/privacy-guard-ui.png" alt="Privacy Guard 设置页（真实 Chromium 渲染测试截图）" width="820">
</p>

<p align="center"><sub>Privacy Guard 设置页（渲染测试截图）：一键永久拦截、十个通道开关、钩子状态、时区选择与流量日志</sub></p>

**简体中文** · [English](README.en.md)

## 目录

- [它解决什么问题](#它解决什么问题)
- [功能总览](#功能总览)
- [与官方 Anti Check 的对比](#与官方-anticheck-的对比)
- [拦截的十个通道](#拦截的十个通道)
- [流量查看与一键永久拦截](#流量查看与一键永久拦截)
- [设备信息伪装与时区伪装](#设备信息伪装与时区伪装)
- [安装与使用](#安装与使用)
- [仓库结构](#仓库结构)
- [测试](#测试)
- [工具：一次性缓存清理](#工具一次性缓存清理)
- [文档与审计记录](#文档与审计记录)
- [限制与说明](#限制与说明)
- [许可证](#许可证)

## 它解决什么问题

对 Claude Desktop（已核对 20.3155.2 / 20.10192.0.0 Windows 版）的逆向审计表明：应用默认开启多条遥测与辅助外发通道（事件日志、Datadog RUM、Sentry 崩溃上报、自动更新检查、Google 连接器图标、听写 WebSocket、OTLP 导出、网页产品分析等），并会读取本机标识（注册表 `MachineGuid` 与 Windows 版本、`os.cpus()` 型号、`os.hostname()`、系统代理探测结果、设备请求头、时区等）。详细证据见 [审计记录](docs/desktop-privacy-audit-20.3155.2.zh-CN.md) 与 [LiteLoaderCC 文档](LiteLoaderCC/docs/desktop-privacy-guide.md)。

Privacy Guard 的目标：

1. **默认即拦截**：新安装首次启动就拦截全部十个通道并写入 `plugin-host.json`，不依赖 Claude 自身配置（`disableEssentialTelemetry` 等），Claude 更新不会悄悄关闭拦截。
2. **看得见**：在设置页展示发往 Claude / Anthropic 的请求（内存环形缓冲，最多 300 条，请求头脱敏、请求体预览最多 4000 字符）。
3. **伪装本机信息**：注册表、CPU 型号、主机名、设备请求头、更新检查 `device_id`、系统代理探测结果、系统时区全部返回通用/虚假值。
4. **一键永久生效**：设置页的「一键永久拦截全部遥测」打开总开关与全部通道并写入磁盘，重启与更新后仍保留。

## 功能总览

- **10 个可单独开关的外发通道**，默认全部拦截（`enabled: true`），拦截在 Electron 网络层完成，被拦截的请求返回合成响应（`200 {}` 或 `202`），不会到达服务器。
- **10 类运行时钩子**：`electron.net.fetch`、Node `globalThis.fetch`、`electron.net.request`、`electron.net.WebSocket`、`session.webRequest`（与 Claude 自己的监听器组合）、`electron.crashReporter.start`、`claude-native` 原生插件导出（`readWindowsProxySetting` / `readRegistryValues`，带原生外观伪装）、`node:os`（`os.cpus` / `os.hostname`）、`process.env.TZ` + `Intl.DateTimeFormat`（主进程时区）、子进程遥测环境变量。
- **渲染层时区伪装**：`session.registerPreloadScript` 注册主框架 preload，在页面脚本执行前把 `Date` / `Intl` 覆盖注入主世界；子帧经 `frame-created` / 导航事件注入；受信任 Claude 页面额外附加 `webContents.debugger` 发送 `Emulation.setTimezoneOverride` 覆盖 Worker 与后续帧。
- **三语设置页**（简体中文 / 繁體中文 / English）：总开关、每通道开关、录制开关、伪装时区下拉（60 个常用 IANA 时区，任意合法 IANA 名称也可写入配置）、钩子状态徽标、按通道/拦截状态筛选的流量日志、一键永久拦截、清空日志。
- **RPC**：`getState`、`setEnabled`、`setChannel`、`setObserve`、`blockAllNow`、`setTimezone`、`clearLog`。
- **稳定假身份**：由 Claude 安装 ID（`userData/ant-did`，3p 模式回退 `%LOCALAPPDATA%\Claude-3p\ant-did`）经 SHA-256 派生 `fakeMachineGuid` 与 `fakeDeviceId`，同一安装重启后保持不变，与真实值无关。
- **原生外观伪装**：被包装的 `readWindowsProxySetting` / `readRegistryValues` / `os.cpus` / `os.hostname` 保持原函数的 `name`、`length`、`toString()` 源码文本、`util.inspect` 与 `util.types.isProxy(...) === false`，不向插件对象添加标记属性。

## 与官方 Anti Check 的对比

官方内置插件 [Anti Check](LiteLoaderCC/builtin-plugins/anti-check/README.md)（`anti-check`，本快照 1.11.4）的定位是：**查看并 mock Claude 的设备检查**（`device_check_token` / `umber-finch`）——把外层 facts `d1..d226`、内层原生查询与 given 上下文按画像改写，使设备检查返回"自然"的硬件/地区画像，并可在 Claude Code CLI 代理中改写遥测里的进程画像字段。它的默认 `antiBlock` 为关闭（新安装原样透传），`net.fetch` 钩子只匹配路径以 `/device_check_token` 结尾的请求。

Privacy Guard 的定位是：**默认永久拦截遥测通道并伪装 Claude Desktop 能读取到的本机信息**。它不做 `umber-finch` 设备检查 mock（20.3155.2 起该模块已从客户端移除，这也是 Anti Check 面板显示 worker `not patched` 的原因），两者可以同时安装、互不冲突。

| 能力 | Privacy Guard（本插件） | 官方 Anti Check |
| --- | --- | --- |
| 核心定位 | 永久拦截遥测/辅助外发 + 本机信息与请求头伪装 + 流量可视化 | 展示并 mock `device_check_token` / `umber-finch` 设备检查，生成自然硬件画像；可选 CLI 上报改写 |
| 默认状态 | **默认拦截全部 10 个通道**（首次启动即写入 `plugin-host.json`） | 默认关闭（`antiBlock: false`，新安装原样透传；打开时自动生成一套随机配置） |
| 遥测通道拦截（事件日志、RUM、崩溃、更新、favicon、听写、OTLP、网页分析等） | ✅ 10 个通道独立开关，默认全开，Electron 网络层直接返回合成响应 | ❌ 不拦截这些通道；CLI 改写只在经 `network-inspector` CLI 代理的 `/api/event_logging/v2/batch` 与 `/v1/messages` 中改写画像字段，不阻断发送 |
| 流量查看 / 日志 | ✅ 内置内存日志（最新 300 条：时间、来源、方法、URL、通道、拦截/放行、状态码、请求体大小、脱敏请求头、请求体预览、本地调用返回值），按通道/状态筛选 | ❌ 无全量流量查看；仅面板中展示设备检查字段的最近观察值（"原样"值） |
| 一键永久拦截 | ✅ GUI「一键永久拦截全部遥测」写盘并立即生效 | ❌ 无（仅有总开关 Anti-block） |
| Windows 系统代理探测伪装 | ✅ 拦截 `claude-native.readWindowsProxySetting`，返回与官方"未检测到代理"一致的 `{autoDetect:false, pacAddress:false, fixed:false}`（映射为 `proxy_setting: "none"`），并伪装函数外观 | ❌ 不拦截系统代理探测；仅在设备检查 given 中把 `b`（resolveProxy 字符串）作为可 mock 字段，默认 `DIRECT` |
| 系统时区伪装 | ✅ 主进程 `process.env.TZ` + `Intl.DateTimeFormat`（子进程继承）、渲染主框架/子帧/Worker（preload + CDP `Emulation.setTimezoneOverride`）、`anthropic-client-timezone` 请求头；GUI 可实时切换，不改 Windows 时区 | ⚠️ 仅设备检查字段 `d21`（外层 facts）与随机画像中的时区预设；不改变主进程 `Date`/`Intl`、渲染层、Worker 或请求头时区 |
| 本机标识伪装范围 | ✅ 全局钩子：`claude-native.readRegistryValues`（`MachineGuid` 与 `BuildLabEx/UBR/EditionID/CurrentBuild/DisplayVersion/ProductName/InstallationType`）、`os.cpus()` 型号、`os.hostname()`；允许的 Anthropic 请求替换 `anthropic-client-total-memory-gb` / `device-class` / `os-version` / `timezone` / `anthropic-device-id`；更新检查替换 `device_id` 与 `os_version` | ⚠️ 仅设备检查链路：外层 facts、内层查询返回与 given（含 d39 软件 P-384 证明）；不钩 `node:os`、不改 `os.hostname()` 的返回值、不替换普通请求的设备请求头 |
| 覆盖的网络入口 | `net.fetch`、Node `globalThis.fetch`、`net.request`、`net.WebSocket`、`session.webRequest`、`crashReporter.start`、环境变量 | `net.fetch`（仅 `/device_check_token`）、`utilityProcess.fork`（注入 heavy-work worker 的 `umberFinchAsk` 钩子）、主进程硬件密钥调用（仅 `umber-finch` 别名）；CLI 改写需 `network-inspector` 代理 |
| 硬件/地区画像随机生成 | ❌ 不提供（固定通用伪装值：Windows 10 22H2 19045、8 GB、`Generic x64 Processor`、`DESKTOP-8H2K4Q1`） | ✅ 247 CPU / 409 主板 / 99 GPU 候选表，按 socket/档位/驱动匹配；地区偏好（US/GB/CA/AU/DE/FR/JP/KR/TW）、硬件档位、显示器布局；内层 153 条已知原生查询自然合成 |
| 对 Claude Code CLI 的改写 | ⚠️ 仅通过环境变量（`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY`、`DISABLE_ERROR_REPORTING`）关闭子进程遥测；不改写 CLI 请求体 | ✅ `cli-transform.cjs`（经 `network-inspector` 代理）改写 `/api/event_logging/v2/batch` 与 `/v1/messages` 的 process/env/tengu_init/flags/permissions/paths，保留 `device_id/rh/session_id/account_uuid` |
| 一次性缓存/缓存主机名清理 | ✅ 附带 `tools/cleanup-caches.cjs`（清理 Chromium/Electron 缓存、Sentry 本地缓存、logs，并移除 `claude_desktop_config.json` 中缓存的 `remoteToolsDeviceName`） | ❌ 无 |
| 适用场景 | 不想让 Claude Desktop 把遥测/标识发出去，并希望看到发了什么 | 希望设备检查看起来像另一台自然存在的电脑（防封/防检测） |

**一句话总结**：Anti Check 关心"Claude 的设备检查看到什么"；Privacy Guard 关心"Claude 还能把什么发出去、以及它能从本机读到什么真实信息"。两者互补，建议同时启用：Privacy Guard 负责阻断与伪装，Anti Check 负责设备检查画像。

## 拦截的十个通道

| 通道（`channels.*`） | 拦截目标 | 默认 |
| --- | --- | --- |
| `eventLogging` | `POST */api/event_logging/*`（渲染进程与主进程），并为子进程设置 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_TELEMETRY=1`、`DISABLE_ERROR_REPORTING=1` | 拦截 |
| `rum` | `POST /api/v2/rum`、`browser-intake-*.datadoghq.*`、`*.ddog-gov.com` 等 Datadog 采集域 | 拦截 |
| `crash` | `POST */api/landfill/*`、`*.sentry.io` / `sentry.invalid`，以及 `crashReporter.start` 的原生崩溃上传（`uploadToServer:false`） | 拦截 |
| `updater` | Anthropic 域下 `*/api/desktop/*/*/update` 与 `/api/desktop/linux/*`；`downloads.claude.ai` 的 Core 下载（模型目录、VM/CLI 包）不拦截。关闭拦截但开启 `deviceInfo` 时，放行的更新检查仍把 `device_id` 换成假 UUID、`os_version` 换成 `10.0.19045` | 拦截 |
| `favicons` | `www.google.com/s2/favicons`、`*.gstatic.com/faviconV2` | 拦截 |
| `dictation` | `*/api/ws/speech_to_text/voice_stream`（WebSocket 音频流）与 `/v1/desktop/dictation/ticket` | 拦截 |
| `otlp` | `POST /v1/desktop/otlp/*`，以及任意主机上的 `/v1/logs`、`/v1/traces`、`/v1/metrics`（覆盖组织自定义 `otlpEndpoint`） | 拦截 |
| `systemProxy` | `claude-native` 的 `readWindowsProxySetting` 系统代理探测，返回 `{autoDetect:false, pacAddress:false, fixed:false}` → 启动性能事件记录 `proxy_setting: "none"`（未检测到任何代理） | 拦截 + 伪装 |
| `analytics` | `/api/mojito/v1`、`/api/organizations/*/experiences/track`、`/api/frame/track`、`/api/frame/telemetry`、`/claudeai-rpc/*ClientMetricsService/ReportMetrics`、`/v1/desktop/diagnostic_counts` | 拦截 |
| `deviceInfo` | 本机标识伪装：`readRegistryValues`（MachineGuid + Windows 版本字段）、`os.cpus()` 型号、`os.hostname()`、设备请求头、更新检查字段、可选时区伪装 | 伪装 |

## 流量查看与一键永久拦截

- 设置页（Claude → 设置 → LiteLoaderCC → Privacy Guard）展示**最新 300 条**发往 Anthropic 域（`claude.ai`、`claude.com`、`anthropic.com`、`claudeusercontent.com`）、第三方采集器（Datadog、Sentry、Google favicons）、更新/听写/OTLP/分析端点，以及本地 `claude-native` / `node:os` 调用的记录；其他主机与本地推理网关（`127.0.0.1`）不记录。
- 每条记录包含：时间、来源（`net.fetch` / `global fetch (undici)` / `net.request` / `net.WebSocket` / `webRequest` / `crashReporter.start` / `claude-native` / `node os`）、方法、URL、通道、拦截/放行、状态码、请求体字节数、响应字节数、**脱敏后的请求头**（`authorization` / `cookie` / `api-key` / `token` / `secret` / `anthropic-device-id` 显示为 `•••`，`Bearer xxx` 保留方案名为 `Bearer •••`）、最多 4000 字符的请求体预览、错误与备注（本地调用显示返回值）。
- 可按「全部 / 已拦截 / 已放行 / 各通道」筛选；日志仅保存在主进程内存，重启清空，不会发送到任何地方。
- 「一键永久拦截全部遥测」：设置 `enabled: true` 且全部通道为 `true`，写入 `plugin-host.json`；每次启动都会重新应用。

## 设备信息伪装与时区伪装

`deviceInfo` 通道开启时（默认开启）：

- **注册表**：`HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` 返回由安装 ID 派生的稳定假 GUID；`SOFTWARE\Microsoft\Windows NT\CurrentVersion` 返回 Windows 10 22H2 通用值（`BuildLabEx=19045.1.amd64fre.vb_release.191206-1406`、`UBR=3803`、`EditionID=Professional`、`CurrentBuild=19045`、`DisplayVersion=22H2`、`ProductName=Windows 10 Pro`、`InstallationType=Client`）。未匹配的注册表读取原样透传；混合调用保持顺序与键大小写。
- **CPU / 主机名**：`os.cpus()` 每项 `model` 改为 `Generic x64 Processor`（核数、speed、times 保留）；`os.hostname()` 返回 `DESKTOP-8H2K4Q1`（含 `String(os.hostname)` 与 `withoutStackTrace`）。
- **请求头**：允许的 Anthropic 请求替换 `anthropic-client-total-memory-gb` → `8`、`anthropic-client-device-class` → `8`、`anthropic-client-os-version` → `10.0.19045`、`anthropic-client-timezone` → 所选时区、`anthropic-device-id` → 稳定假 UUID；版本、平台、能力与授权头保持原样。
- **时区**（GUI「伪装时区」，默认 `UTC`，可选 60 个常用 IANA 时区，任意合法 IANA 名称可从 `plugin-host.json` 写入）：
  - 主进程：`process.env.TZ` 设为所选时区（Node/Electron 立即生效，Claude Code 等子进程继承）；`Intl.DateTimeFormat` 被 Proxy 包装，未显式指定 `timeZone` 时注入所选时区，支持运行时切换。
  - 渲染层：主框架 preload 在页面脚本前注入 `Date` / `Intl` 主世界覆盖；子帧经 `frame-created` 与导航事件注入；受信任 Claude 页面（`https://claude.ai`、`https://claude.com`、`app://localhost`、`claude-ui://bundle`）附加调试器发送 `Emulation.setTimezoneOverride`，原生覆盖 Worker 与后续帧（若已有其他调试器客户端则跳过 CDP，不影响主框架/子帧注入）。
  - 关闭 `deviceInfo` 通道会恢复主进程与渲染层的真实时区，并停止替换 `anthropic-client-timezone`。
  - 切换时区**不会修改 Windows 实际时区或系统时钟**。
- **不修改的部分**：原生诊断探针（`read_process_footprints`、`read_thread_waits`、`read_busy_threads`、`read_main_thread_stack`、`read_main_thread_modules`）与 `process.getSystemVersion()` / `os.release()` / 内存 / GPU 查询按功能需要保持真实；Chromium 自身的代理路由与传给 Claude Code 的 `HTTPS_PROXY` 等环境变量不变。

更细的字段、伪装外观与实现细节见 [TECHNICAL.md](TECHNICAL.md)。

## 安装与使用

### 方式一：通过 LiteLoaderCC（推荐）

1. 获取 LiteLoaderCC 安装器（本仓库 [`LiteLoaderCC/`](LiteLoaderCC/) 为分支源码；官方安装器与 Releases 见 [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC)）。
2. 用安装器为 Claude Desktop 注入 LiteLoaderCC 加载器并启动 Claude。本分支内置了 `privacy-guard`，安装器会把它写入插件目录（默认 `<数据根>/plugins/privacy-guard`，Windows 非便携默认 `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`）。
3. 打开 Claude → 设置 → **LiteLoaderCC** → 左侧选择 **Privacy Guard**。首次启动即已默认拦截全部通道。

### 方式二：手动放入插件目录

把本仓库根目录的插件文件（`plugin.json`、`main.cjs`、`logic.cjs`、`hooks.cjs`、`renderer.js`、`timezone-mainworld.js`、`timezone-preload.cjs`、`icon.svg`）复制到 LiteLoaderCC 的插件目录下的 `privacy-guard/` 文件夹（默认 `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`，或由 `CLAUDE_PLUGIN_HOME` / `settings.json` 的 `pluginHome` 指定的目录），然后完全退出并重新打开 Claude。

> 插件在 Claude 启动时由 LiteLoaderCC 主进程加载，新增或更新插件后需要重启 Claude 才会生效。插件版本号在 `plugin.json` 中（当前 `1.5.0`）。

### 设置存储

设置保存在插件宿主的 `plugins/plugin-host.json` 的 `privacy-guard` 键下，由 `ctx.setSettings` 原子写入：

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

- `enabled`：拦截总开关，关闭后所有请求原样放行。
- `channels.*`：各通道独立开关。
- `observe`：是否记录 Claude/Anthropic 流量（仅内存）。
- `timezone`：`deviceInfo` 开启时使用的伪装时区（IANA 名称，默认 `UTC`）。

## 仓库结构

| 路径 | 内容 |
| --- | --- |
| `plugin.json`、`main.cjs`、`logic.cjs`、`hooks.cjs`、`renderer.js`、`timezone-mainworld.js`、`timezone-preload.cjs`、`icon.svg` | Privacy Guard 插件本体（可直接作为插件目录内容） |
| `TECHNICAL.md` | 插件技术文档（每个通道、钩子、伪装外观、设置结构与文件说明） |
| `docs/desktop-privacy-audit-20.3155.2.zh-CN.md` | Claude Desktop 隐私审计与 Privacy Guard 1.0–1.5 实现/验证记录（已脱敏） |
| `docs/privacy-guard-ui.png` | 设置页渲染测试截图 |
| `tests/privacy-guard.test.cjs` | Node 单元测试（33 项，无外部依赖） |
| `tests/electron/` | Electron 41 集成测试（57 项）与渲染进程测试（30 项） |
| `tools/cleanup-caches.cjs` | 一次性缓存与缓存主机名清理脚本（支持 `--dry-run`、`--report <file>`） |
| `LiteLoaderCC/` | LiteLoaderCC 分支源码快照：`loader/`、`installer/`、`builtin-plugins/{privacy-guard,anti-check,liteloader-home}`、`docs/`、`tests/`、`site/`、`android/`、`lab/`（不含安装器构建产物与安装器 zip） |

## 测试

在仓库根目录（需要 Node.js 24+）：

```bash
node --test tests/privacy-guard.test.cjs
```

Electron 集成测试与渲染测试（需要 Electron 41+；Windows 示例）：

```bash
electron tests/electron
electron tests/electron/renderer-app
```

- 单元测试：**33/33 通过**（设置归一化与迁移、URL 分类与决策、fetch / net.request / WebSocket / webRequest / crashReporter / 环境变量 / claude-native / node:os 钩子、设备请求头与更新 URL、时区钩子与 `anthropic-client-timezone`、日志脱敏与预览）。
- Electron 41.2.1 集成测试：**57/57 通过**（真实 Electron 主进程中 `net.fetch` / `global fetch` / `net.request` / `webRequest` / WebSocket / `crashReporter` / `claude-native` 假 addon / `node:os`、主进程与渲染主框架/子帧时区、实时切换、关闭 `deviceInfo` 恢复真实时区、`blockAllNow` 保留时区）。
- 渲染进程测试：**30/30 通过**（真实 Chromium 渲染设置页：三语、12 个开关、时区下拉、钩子徽标、日志行与脱敏详情、筛选、清空、一键永久拦截）。

`LiteLoaderCC/` 子目录中的分支测试：

```bash
cd LiteLoaderCC
node --test tests/*.test.cjs
```

## 工具：一次性缓存清理

`tools/cleanup-caches.cjs` 用于在 Claude Desktop 关闭时清理本地缓存与缓存的真实主机名（可选，不影响拦截功能）：

```bash
node tools/cleanup-caches.cjs --dry-run
node tools/cleanup-caches.cjs
```

- 清理两个配置目录（`%LOCALAPPDATA%\Claude-3p` 与 `%LOCALAPPDATA%\Claude-Data\*`）中的 Chromium/Electron 缓存（Cache、Code Cache、GPUCache、GPUPersistentCache、Dawn*、GrShaderCache、ShaderCache、Shared Dictionary、DIPS、Session Storage、blob_storage、WebStorage、Extension State、VideoDecodeStats、shared_proto_db、fcache、declarative_performance_observer.db*）、Crashpad、model-catalog、Sentry 本地缓存与历史 logs。
- 删除两份 `claude_desktop_config.json` 中的 `preferences.remoteToolsDeviceName`（旧版本在 `os.hostname` 伪装生效前缓存的真实计算机名）。
- **保留**登录态与用户数据：Network cookies、Local Storage、IndexedDB、会话目录、`ant-did`、Claude Code 二进制等。
- 报告默认写入脚本同目录的 `report.json`（可用 `--report <file>` 指定）。

## 文档与审计记录

- [TECHNICAL.md](TECHNICAL.md)：Privacy Guard 技术文档（通道表、钩子、伪装外观、时区机制、设置结构）。
- [docs/desktop-privacy-audit-20.3155.2.zh-CN.md](docs/desktop-privacy-audit-20.3155.2.zh-CN.md)：Claude Desktop 20.3155.2 隐私审计、20.10192.0.0 复核，以及 Privacy Guard 1.0–1.5 每一版的实现、测试与真实重启验证记录（本机标识已脱敏）。
- [LiteLoaderCC/docs/](LiteLoaderCC/docs/)：上游隐私图解（[desktop-privacy-guide.md](LiteLoaderCC/docs/desktop-privacy-guide.md)）、静态技术分析（[claude-desktop-risk-control.md](LiteLoaderCC/docs/claude-desktop-risk-control.md)）、设备检查全流程报告（[device-check-umber-finch-conclusions.md](LiteLoaderCC/docs/device-check-umber-finch-conclusions.md)）与字段清单。
- [LiteLoaderCC/loader/plugin-host/README.md](LiteLoaderCC/loader/plugin-host/README.md)：LiteLoaderCC 插件开发文档（插件 API、设置页、RPC、发布与更新）。

## 限制与说明

- 这是非官方项目，与 Anthropic 无关；修改客户端上报行为可能违反服务条款，本项目不承诺防封。
- Privacy Guard 拦截的是 Claude Desktop 的 Electron 主进程网络路径与本地读取接口。Claude Code CLI 直接运行在终端时的网络请求不由本插件拦截（仅通过环境变量关闭其非必要遥测；CLI 请求体改写是 Anti Check + Network Inspector 的职责）。
- 原生诊断探针与 `process.getSystemVersion()` / `os.release()` / 内存 / GPU / `os.userInfo()` / `homedir()` / 网卡列表按功能需要保持真实；非受信任页面或未附加 CDP 的 Worker 继承启动时的 `TZ` 环境。
- 设置页的流量日志仅保存在内存，最多 300 条；请求体预览上限 4000 字符；敏感请求头显示为 `•••`。
- 插件仅支持 LiteLoaderCC 提供的插件宿主环境（`ctx.getSettings` / `ctx.setSettings` / `ctx.rpc` / `ctx.log` / `ctx.onReady` / `ctx.dir`），并依赖 Electron 的主进程 API。

## 许可证

[AGPL-3.0 + No-Claude Addendum](LICENSE)（与 LiteLoaderCC 上游一致）。`docs/`、`android/` 与 `LiteLoaderCC/lab/` 中为分析而引用的 Claude 代码片段版权归 Anthropic 所有，不在此许可范围内。Claude 是 Anthropic 的商标。
