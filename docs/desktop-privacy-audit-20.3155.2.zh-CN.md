# Claude Desktop 20.3155.2 隐私审计（2026-12-29）

审查对象：本机安装的 Claude Desktop（官方安装包，`C:\Program Files\WindowsApps\Claude_20.3155.2.0_x64__pzs8sxrjxfjjc\app`，`@ant/desktop 20.3155.2`）。同时参考本项目此前对 19.39 / 20.3155.1 的分析（[desktop-privacy-guide.md](../LiteLoaderCC/docs/desktop-privacy-guide.md)、[claude-desktop-risk-control.md](../LiteLoaderCC/docs/claude-desktop-risk-control.md)、[device-check-umber-finch-conclusions.md](../LiteLoaderCC/docs/device-check-umber-finch-conclusions.md)）。

审计脚本与中间产物：`lab/audit-20.3155.2/`（`scan.cjs`、`kw.cjs`、`patterns-*.json`、`native-exports.txt`）。

## 一、结论摘要

**没有发现“窃取”类行为**：代码里没有读取浏览器 Cookie / 密码 / 其他应用数据的功能，没有全局键盘记录，也没有在用户未操作时截屏、开摄像头或麦克风。原生模块里的截图、模拟键鼠函数属于“电脑操控（computer use）”功能，只有在用户显式启用并授权后才会被调用。

**但 Claude Desktop 默认开启遥测，并确实在向外发送**：

- 使用事件（analytics events）、性能计时（Datadog RUM）、崩溃与错误报告三条通道在 20.3155.2 中仍存在。
- 本机没有关闭这些开关，运行日志证明应用正在尝试发送：`main.log` 有 24 次 `[EventLogging] Flushing is on`，并有 3 次 `POST threw`（超时/连接失败）；另有 3 次 `/api/v2/rum` 请求转发失败（因网络/代理）。也就是说，本机目前只是因为网络没打通才没发出去。
- 发送的是**设备/性能/账号标识类元数据**（CPU 型号、内存、OS 版本与构建、显卡、进程内存占用、随机安装 ID、账号 UUID 等）和使用事件，**不是聊天内容**；崩溃报告在特定情况下可能带上进程内存快照（minidump）。
- 20.3155.1 中被分析过的 `umber-finch` 设备检查在 20.3155.2 中已经**不存在**（整个 `app.asar` 中 `umberFinch` / `umber-finch.bin` / `device_check_token` 均为 0 命中，原生模块也没有 `umberFinchAsk` 导出）。这也是 Anti Check 的 worker Hook 显示 `not patched` 的原因。

## 二、20.3155.2 内置的出站白名单与开关

主进程 `index.chunk-f5dm9mwu.js` 里有一张名为“出站目的地”的表（混淆后的主机名通过 `.vite/build/managedConfigSchemas.js` 还原）：

| 类别 | 主机 / 路径 | 开关键（配置） | 用途 |
|---|---|---|---|
| `crash-reports` | `claude.ai` `/api/landfill/desktop/` | `disableEssentialTelemetry` | 崩溃与错误报告 |
| `datadog-rum` | `claude.ai` `/api/v2/rum`；`browser-intake-datadoghq.com` 等 7 个 Datadog 采集域 | `disableEssentialTelemetry` | 性能计时（RUM） |
| `anthropic-telemetry` | `claude.ai` `/api/event_logging/`（renderer）；`api.anthropic.com` `/api/event_logging/`（子进程 = Claude Code 遥测） | `disableNonessentialTelemetry` | 分析事件 |
| `connector-favicons` | `www.google.com` `/s2/favicons`；`*.gstatic.com` `/faviconV2` | `disableNonessentialServices` | 连接器图标 |
| `artifact-sandbox` / `mcp-app-sandbox` / `spellcheck-dictionary` | `claudeusercontent.com` 等 CDN / 沙箱域 | `disableNonessentialServices` | 预览沙箱、拼写词典（Linux） |
| `updater` | `downloads.claude.ai`、`releases.claude.com` `/api/desktop/.../update` | `disableAutoUpdates` | 自动更新 |
| `vm-bundle` / `model-catalog` | `downloads.claude.ai` | 无开关（Core） | 下载 Claude Code 运行包 / 模型目录（5–15 分钟轮询） |
| `dictation` | 由配置提供 | 无开关 | 语音输入 |

开关读取逻辑：`telemetry.disableEssential` / `telemetry.disableNonessential` / `telemetry.disableNonessentialServices` / `autoUpdate.disabled`（也兼容扁平键 `disableEssentialTelemetry` 等）。本机 `AppData\Local\Claude-3p\claude_desktop_config.json` 的 `preferences` 中**没有**这些键，`config_source: local`，因此按默认值运行（未禁用）。

## 三、遥测事件（EventLogging）携带的字段

主进程的通用事件元数据构造（`tbn()`）会给每条事件附带：

- 环境：`product_surface=claude-desktop`、`desktop_variant=production`、`deployment_mode`（本机为 `3p`）、`config_source`、`inference_provider` / `credential_form` / `inference_host`、`app_version`、`commit_hash`、`platform`、`arch`、`installer_variant`、`running_under_translation`
- 系统：`os_version`、`os_release`、`os_build`、`os_build_revision`（Windows UBR）、`os_edition`（EditionID）、`cpu_model`（CPU 型号）、`total_memory` / `free_memory` / `available_memory`、系统提交内存上限与可用量、`device_class`
- GPU 与进程：GPU 型号/驱动类字段（`k6n`）、主进程与渲染进程的内存占用/堆统计（`A6n`、`j6n`）
- 标识：`app_session_id`（每次启动随机 UUID）、`install_id`（持久安装 ID）、`app_uptime_seconds`、`window_count`、`organization_id`
- 身份：`user_properties.user_id` = 账号 UUID（未登录时为 `anonymous`）；`auth.account_uuid`、`auth.organization_uuid`

脱敏：多数事件会删除 `error_message`（`lam_` 开头的事件除外）；HIPAA 相关组织会触发 `rescrub` 与 `withholdSessionText`；`3p` 模式会去掉 `change_key`。

另外有一条“匿名故障行”通道：`user_id` 固定为 `anonymous`，事件名受白名单限制，元数据只含产品面、版本、平台、架构、`os_version`、`installer_variant`。

**注意**：单个业务事件还可以附带自己的字段（例如会话 ID、文件路径、错误信息），本次没有逐个穷举全部事件名。聊天正文没有出现在通用元数据里；是否随某些事件携带会话文字取决于具体事件及组织合规标记（代码里有 `withholdSessionText` 开关）。

## 四、崩溃与错误上报：Sentry SDK 不直连 sentry.io

- `index.pre.js` 里初始化 `@sentry/electron@7.12.0`，配置的 DSN 是占位地址 `https://2f98127cbffe4740b1f767a2de77d23b@sentry.invalid/4507368973008896`（`.invalid` 是保留顶级域，无法解析）。
- 自定义 transport 会把所有信封的 URL 改写为 `https://claude.ai/api/landfill/desktop/v1`（`pZ`），所以错误事件实际发往 Anthropic 自己的 `claude.ai` 接口。
- 初始化参数：`sendDefaultPii:false`；`initialScope.user.id` = 安装 ID；启动时 `crashReporter.start({ submitURL: https://claude.ai/api/landfill/desktop/v1, compress:true, ignoreSystemCrashHandler:true, globalExtra:{ sentry___initialScope:{name, version, installId, versions} } })`。原生崩溃的 minidump 可能包含崩溃进程当时的内存内容。
- 本机现状：`sentry/queue/queue-v2.json` 为空（`[]`），`sentry/scope_v3.json` 存在（user.id、organization_id，tags：`config_source`、`inference_provider`、`cli_binary_sha256`、`accessibility_support`、`hardware_video_encode_at_launch`、`deployment_mode`），userData 下 0 个 `.dmp` 文件。

## 五、第三方端点

- **Datadog RUM**：本地只负责放行/转发 `/api/v2/rum` 与 `browser-intake-*.datadoghq.com`；RUM SDK 本身在远程网页里，不在本地 `app.asar`，因此具体采集字段无法从本地文件确认。此前分析称其记录页面加载速度与错误，录屏采样率写死为 0。
- **Google favicons**：连接器图标的域名会发给 `www.google.com` / `*.gstatic.com`。
- **Sentry**：没有直连 sentry.io 的迹象（DSN 是占位域）。

## 六、原生模块能力盘点（382 个导出，`native-exports.txt`）

已确认被主进程使用的敏感能力及用途：

- `list_tcp_listeners`：本地 Preview 服务用来确认某个监听端口是否属于自己启动的进程（配合 `get_process_lineage`），不是扫描全网端口。
- `read_process_footprints` / `read_process_creation_time`：进程内存与创建时间，用于内存统计与性能事件。
- `read_main_thread_stack` / `read_main_thread_modules`：主线程卡顿/GPU 诊断（上报字段 `gpu_main_thread_module` 等）。
- `read_registry_values` / `enum_registry_subkeys`：读取企业托管配置（Managed Config）以及 OneDrive/Google Drive/Box 等云同步根目录（用于路径安全判断）。
- `hardware_key_get_or_create` / `hardware_key_sign` / `hardware_key_platform_type`：DeviceRegistry，用硬件密钥对设备/会话声明签名，并读取 TPM 固件版本（`tpm_firmware_major/minor`）；面向远程会话与设备绑定。
- `user_dpapi_protect` / `user_dpapi_unprotect`：Windows DPAPI 本地加密存储。
- `read_terminal_foreground` / `read_terminal_key_reader`：与集成终端交互。
- `current_input_age_ms`：系统空闲时间（仅用于“用户是否在电脑前”判断）。
- `read_trusted_roots`：读取系统受信任根证书，用于 HTTPS 信任配置。
- `list_interface_addresses`：本机网卡地址（本地服务绑定判断）。

未发现：读取浏览器 Cookie/密码数据库、全局键盘钩子、隐藏截屏的功能。`cu_*` 系列（列窗口、截屏 JPEG、读控件文字、模拟点击/输入）和 `type_text*` / `mouse_*` 只属于 computer use 功能，本机 `accessibility_support` 标签为 `disabled`。

## 七、本机实测证据（2026-12-28 ~ 12-29）

- 活动数据目录：`%LOCALAPPDATA%\Claude-3p`（`deploymentMode: 3p`，推理走 `[custom-3p] inference apiHost=http://127.0.0.1:18766/`）。
- `logs/main.log`：
  - 24 次 `[EventLogging] Flushing is on: not a CI run`（多次启动均有）。
  - 2026-12-28 04:24:20 `[EventLogging] POST threw: Error: net::ERR_TIMED_OUT`；04:33:42 `ERR_SOCKET_NOT_CONNECTED`；04:37:36 `ERR_CONNECTION_CLOSED`。
  - 04:24:16 / 04:24:20 / 04:33:42 三次 `[custom-3p] request forwarded to the Anthropic host got no response; answering 503 { pathname: '/api/v2/rum' }`。
  - 无 `landfill`、`datadog`、`device_check`、`umber` 相关日志。
- `sentry/queue/queue-v2.json` 为 `[]`；无 `.dmp`。
- 当前 Claude Desktop 进程的 TCP 连接只有一条：到 `127.0.0.1:7890`（本机代理）。
- Claude Code CLI（`%USERPROFILE%\.claude\settings.json` 的 `env`）已设置 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_ERROR_REPORTING=1`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`、`DISABLE_FEEDBACK_COMMAND=1`，CLI 侧非必要遥测已关闭。
- `claude_desktop_config.json` 的 `preferences` 无任何 telemetry/disable 键 → 桌面端遥测按默认开启。

## 八、与 20.3155.1 分析相比的主要变化

1. `umber-finch` 设备检查（外层事实字段 + 加密 wasm 内层查询）在 20.3155.2 中消失，整个包里没有任何相关符号。
2. Sentry 改用占位 DSN `sentry.invalid`，传输统一改写到 `claude.ai/api/landfill/desktop/v1`。
3. 新增 Datadog RUM（`/api/v2/rum` 与 `browser-intake-*.datadoghq.com`）。
4. 新增结构化的出站白名单表与四个配置开关（Essential/Nonessential telemetry、Nonessential services、Auto-updates）；托管配置 schema 中有 “Block essential telemetry” 等项。
5. 事件元数据比 19.39 时期更细：进程内存/堆统计、GPU 主线程信息、OS 构建与版本号、TPM 固件版本等。

## 九、局限与未能确认的部分

- `claude.ai` 网页端是远程内容，不在本地 `app.asar` 中；网页侧是否还有额外上报（例如输入框自动补全、草稿同步等，旧文档提到过）本次无法审。
- 未穷举所有事件名及每个事件携带的业务字段。
- 本机的事件 POST 全部因网络失败，服务器是否收到、保存多久、如何使用看不到。
- 静态字符串检索对混淆代码存在遗漏可能；本报告只覆盖 20.3155.2 Windows 版。

## 十、如果想关闭桌面端遥测

在 3p 本地配置（`telemetry` 段）中设置 `disableEssential: true`、`disableNonessential: true`（可选 `disableNonessentialServices: true`），即可禁用上表对应的出站行为；本次审计**没有改动**任何 Claude 配置。

也可以使用本仓库内置的 **Privacy Guard**（`privacy-guard`）插件：默认并永久拦截上表三条遥测通道（事件日志、Datadog RUM、崩溃/错误上报），在设置页展示发往 Claude / Anthropic 的请求、请求头与请求体预览，并提供「一键永久拦截全部遥测」按钮。详见 [TECHNICAL.md](TECHNICAL.md)。

## 十一、重启后复核与第二轮深度复查（2026-12-28 晚 / UTC 2026-12-29）

本节为重启后的运行期复核与再次逆向检查。工具脚本与原始输出在 `lab/audit-20.3155.2/`（已被 `.gitignore` 忽略）：`deep-scan.cjs`、`asar-grep.cjs`、`binscan.cjs`、`logscan.cjs`、`resolve-hosts.cjs`，输出 `deep-*.txt`、`bin-*.txt`。

### 11.1 Privacy Guard 重启后状态（已核实）

- `loader.log` 2026-12-29T04:05:58Z（本地 20:05）pid 36404，Electron 45.8.2，命中热更新插件宿主 1.3.2。
- `plugin-host.log`：`loaded 3/3 plugin(s)`；`privacy-guard ready: blocking=on channels=eventLogging,rum,crash observe=on hooks: fetch=true request=true webRequest=true crashReporter=true env=true`；renderer 插件 `privacy-guard` 已注入。
- `plugin-host.json` 的 `privacy-guard` 设置：`enabled/observe=true`，三个通道全部 `true`（永久默认）。
- 实际拦截记录（启动约 2 分钟内的日志）：`blocked fetch POST claude.ai/api/event_logging/v2/batch [eventLogging]` ×3、`blocked request POST claude.ai/api/event_logging/v2/batch [eventLogging]` ×3（主进程 EventLogging 发送器，走 `net.request`）、`blocked fetch POST claude.ai/api/v2/rum [rum]` ×3；无 crash/landfill 记录，因为 `crashReporter.start` 已被强制 `uploadToServer:false`，崩溃上报根本没有发起。
- 渲染进程设置页每 2 秒轮询 `privacy-guard.getState`（`sender=2`），说明 UI 页面已打开并在工作。
- 采样时 `claude*.exe` 进程的 TCP 连接只有到 `127.0.0.1:7890`（系统代理）和 `127.0.0.1:18766`（本地推理网关），没有直连外部地址。
- 已安装副本 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 与仓库 `builtin-plugins/privacy-guard/` 7 个文件逐字节一致。

### 11.2 桌面端内置「网络需求目录」中的全部出站类别（从 app.asar 解析，主机名经 `managedConfigSchemas` 值表还原）

主进程把出站行为归为四类开关（`disableEssentialTelemetry`、`disableNonessentialTelemetry`、`disableNonessentialServices`、`disableAutoUpdates`）：

| 类别 | 目标 | 内容 | 当前状态 |
| --- | --- | --- | --- |
| crash-reports | `claude.ai/api/landfill/desktop/` | 崩溃/错误上报 | Privacy Guard 已拦截（crashReporter 关闭 + net.request 拦截） |
| datadog-rum | `claude.ai/api/v2/rum` + `browser-intake-datadoghq.com` / us3 / us5 / ap1 / ap2 / eu / ddog-gov.com | 性能计时 RUM | Privacy Guard 已拦截 |
| anthropic-telemetry | renderer：`claude.ai/api/event_logging/`；子进程：`api.anthropic.com/api/event_logging/` | 桌面端事件日志；Claude Code 使用遥测、插件列表/更新检查、Gateway/API 下的 MCP 服务器列表 | 桌面端已拦截；子进程由环境变量 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_TELEMETRY=1` 与 `~/.claude/settings.json` 关闭 |
| updater | `api.anthropic.com/api/desktop/.../update`、`releases.claude.com`、`downloads.claude.ai` | 自动更新检查 | **未被 Privacy Guard 拦截**；`main.log` 有 23 次 `[updater] Update URL: https://api.anthropic.com`。只涉及版本/平台/渠道，未发现个人数据字段，但属于残余外联 |
| connector-favicons | `www.google.com/s2/favicons`、`*.gstatic.com/faviconV2` | 连接器图标 | **未拦截**；会把连接器域名发给 Google。本机日志无 favicon/google 命中（`mcpServerCount: 0`，未配置连接器） |
| artifact-sandbox | `www.claudeusercontent.com`，防火墙放行 `cdnjs.cloudflare.com`、`fonts.googleapis.com`、`cdn.jsdelivr.net` | 查看 artifact 时的 iframe 与资源 CDN | 仅在打开 artifact 时发生；属于用户主动查看内容 |
| mcp-app-sandbox | `*.claudemcpcontent.com` + `assets.claude.ai`（字体） | MCP App 小组件 iframe | 仅在启用 MCP App 时发生 |
| spellcheck-dictionary | `redirector.gvt1.com`、`*.gvt1.com` | 拼写词典下载（仅 Linux） | 不适用于 Windows |
| dictation | 渲染进程 CSP `connect-src`（`claude.ai` 的语音转写 WebSocket） | 听写/语音输入 | 默认关闭，日志零活动，详见 11.3 |
| vm-bundle / model-catalog | `downloads.claude.ai` | 核心下载（CLI/VM 镜像、模型目录） | 核心功能，无开关；不含用户内容 |

### 11.3 仍存在但当前未触发 / 未覆盖的通道

1. **听写（speech-to-text）WebSocket**：`/api/ws/speech_to_text/voice_stream`，主进程 `createSignedInWebSocket` 用 `electron.net.WebSocket` + `defaultSession` Cookie 建立，音频为 Opus / linear16（48 kHz 单声道），参数含 `organization_uuid`、`language`、`keyterms`、`client_platform=desktop_app`、`use_case`。另有 `/v1/desktop/dictation/ticket`。默认禁用（快捷键 Ctrl+Alt+Space），`main.log` 中 `speech|dictation|voice_stream` 0 命中。Privacy Guard 未把它列为拦截通道；即使运行，`session.webRequest` 观察钩子可能显示 WS 升级请求但不会阻断（是否触发 webRequest 尚未实测）。
2. **3p 模式下听写目标地址**：`claudeAiUrl()` 实际取自主窗口 URL `getMainWindowUrl()`；当前 3p 部署返回 `app://localhost`，所以 `gVa()` 生成的地址是 `app://localhost/api/ws/...`（不是 `wss://claude.ai`），听写在当前配置下很可能不可用；1p 正式模式才是 `wss://claude.ai/...`。未做端到端听写验证。
3. **OTLP 事件导出**：主进程 `g_s()` 仅在 `otlpEndpoint` 已配置或 `otlpDesktopLogLevel !== "off"` 时启动，导出「审计记录」到指定 `otlpEndpoint`，或经本地网关 POST `/v1/desktop/otlp/v1/logs`。当前 `claude_desktop_config.json`、`config.json`、`configLibrary`、环境变量均无 `otlp`/`OTEL_` 键，`main.log` 无 `Desktop OTLP event export enabled` → 未运行。若托管配置设置 `otlp_app_event_level`，会成为 Privacy Guard 三通道之外的又一出站面。
4. **`experiences/track`、`/api/bootstrap/{org}/app_start`、`/v1/desktop/diagnostic_counts`**：渲染进程有调用点，主进程 `sx()` 会话 API 白名单会把它们发往已配置的会话主机（当前 `127.0.0.1:18766` 本地网关），不会转发到 Anthropic 主机；`main.log` 中 `experiences|diagnostic|track` 0 命中。custom-3p 只把网络需求目录里允许的 renderer 端点转发到 Anthropic 主机（本机日志中只出现过 `/api/v2/rum` 转发 503）。
5. **Claude Code 子进程**：使用独立网络栈，Privacy Guard 的 fetch/request 钩子覆盖不到；由环境变量守卫（`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY`、`DISABLE_ERROR_REPORTING`）+ `~/.claude/settings.json` 的 `env` 抑制。当前会话环境已确认这几个变量生效；`cli-diagnostics.jsonl` 中无 statsig/telemetry/upload/otlp 命中。
6. **`~/.claude/telemetry/` 空目录**：无本地遥测队列文件。

### 11.4 辅助二进制与启动脚本扫描（已核实）

- `chrome-native-host.exe`、`claude-make-data-folder.exe`、`claude-ssh-askpass.exe`、`claude-ssh-broker.exe`、`claude-ssh-proxy.exe`、`cowork-svc.exe`、`github-mcp-server.exe` 全部为 Go 二进制；字符串扫描只发现 DigiCert/Go 文档/GitHub 相关 URL 与 github-mcp 的 `api.githubcopilot.com` / `api.github.com`，**没有任何遥测 SDK 或 Anthropic 遥测端点**。关键字 `sentry` 的计数是 `isEntry`、`osEntryPoints` 等字符串的误报。
- `cowork-svc.exe` 内含 gVisor/OpenSSH 代码；`cowork_vm_node.log` 显示本机 `win32/x64, hcs_not_available`，VM 未启动，`rootfs.vhdx missing`；`ssh.log` 显示无 WSL 发行版。
- `start-scripts/subframeMediaDevices.js` 注入所有 frame，但只做一件事：对跨域子 frame 隐藏 `navigator.mediaDevices.enumerateDevices`（防设备指纹），属保护性脚本。
- `start-scripts/artifactAppWindowGlobals.js` 给 `*.claudeusercontent.com` 的 artifact 页面暴露 `desktop_port` 桥（`__claudeDesktop` / `claudeArtifacts`），能力分三层：基础（窗口/安装状态/平台）、需用户逐项授权的第 2 层（通知、全局快捷键、悬浮覆盖、菜单栏/托盘）、需明确授权的第 3 层 `full-access`（文件系统读写/目录操作、`shell.openPath/showItemInFolder/trashItem`、`childProcess.exec/spawn`、PTY）。授权提示文案为「Allow the artifact in this window to run commands on this computer?」。本机未安装任何 artifact 桌面应用，仅存在 3 字节的 `artifact-camera` 标记文件。属于**用户同意后才生效**的高权限能力，不是静默行为。

### 11.5 本地数据残留（逐项核实）

| 位置 | 内容 | 敏感性 |
| --- | --- | --- |
| `%LOCALAPPDATA%\Claude-3p\sentry\scope_v3.json` | 最近 100 条 breadcrumb：`electron.net` URL（已脱敏为 `<url>` 或 `file:`）、UI 事件、console 日志（含 plugin-host 日志与 Claude 警告）；`contexts.managed_config`（完整解析后的配置：`disable*Telemetry:false` 等）、`user.id`、`organization_id`、tags（`cli_binary_sha256`、`deployment_mode` 等） | 伪匿名 ID + 配置元数据；**未发现 token/cookie/路径**；上传已阻断，但文件仍会更新 |
| `%LOCALAPPDATA%\Claude-3p\sentry\queue\queue-v2.json` | `[]` | 无待发队列；无 `.dmp` 文件 |
| `%LOCALAPPDATA%\Claude-3p\logs\main.log`（1.48 MB） | 本地路径（`%LOCALAPPDATA%\...`）、UUID、网关/更新 URL、GrowthBook 特性开关（`chicago_config enabled=false`）等 | 无 email、无 `sk-ant`、无 Bearer/cookie、无提示词正文（PII 扫描 0 命中；1 处 "system prompt" 字样为功能描述日志） |
| `%LOCALAPPDATA%\Claude-3p\logs\cli-diagnostics.jsonl`（2.08 MB，13,417 行，约 60 种事件） | 仅时长、布尔值、错误类型等元数据；无路径/邮箱/token/提示词 | 仅本地写入（`CLAUDE_CODE_DIAGNOSTICS_FILE`）；未发现自动上传逻辑，只在用户手动「导出支持包」时被打包（`buildSupportBundle` 生成 zip，包含日志、诊断、崩溃列表、已保存的 SSH 主机名） |
| `%LOCALAPPDATA%\Claude-3p\logs\claude.ai-web.log` / `cowork_vm_node.log` / `ssh.log` | 仅 MaxListeners 警告与生命周期日志 | 低 |
| `%LOCALAPPDATA%\Claude-3p\local-agent-mode-sessions\...\local_*.json` | 会话元数据：`initialMessage`（首条提示文本，已脱敏）、标题、`cwd`、`emailAddress: claude-3p@localhost`、`systemPrompt`；`cowork_profile_photos.json` 含头像 `data:image`；`cowork_account_settings.json` 含显示名（已脱敏）、`work_function: Software Engineer`；`usage-ledger/*.ndjson` | 本地明文，含个人资料与首条提问 |
| `%LOCALAPPDATA%\Claude-3p\claude-code-sessions\...\local_*.json` | 会话标题、`cwd`、`permissionMode: bypassPermissions`、`chromePermissionMode: skip_all_permission_checks`、`promptAppendSnapshot` | 本地明文 |
| `%USERPROFILE%\.claude\projects\*.jsonl`（26 MB，5 个会话） | 完整对话记录与工具结果（明文 JSONL）；`file-history` 1.3 MB；`shell-snapshots` 96 KB（未发现 TOKEN/KEY/SECRET/PASSWORD/AUTH 字符串） | 本地明文，含全部对话与工具输出 |
| `%USERPROFILE%\.claude.json` | `machineID`、`userID`（哈希）、项目路径列表、插件使用计数 | 伪匿名 ID + 路径 |
| `Local Storage/leveldb` | 命中 `account_uuid`、`experiment` 键名；无 `sk-ant`/oauth/token/sessionKey/email 等命中 | 低 |
| `Network/Cookies` | Chromium 加密 Cookie 库，运行时被锁（EBUSY），未读取 | 未验证 |
| `Network/Network Persistent State` | 历史主机：`downloads.claude.ai`、`claude.ai`、`api.anthropic.com`、`api.github.com` | 低 |

### 11.6 配置层面的隐私/安全风险（非遥测外发）

- `claude_desktop_config.json` 的 `preferences` 中 `bypassPermissionsOptInByAccount` / `bypassPermissionsGateByAccount` 为账号开启，`epitaxy-folder-permission-mode-v2` 对若干本地目录（工作目录与本地推理网关目录，已脱敏）设为 `bypassPermissions`；会话元数据也显示 `permissionMode: bypassPermissions`、`chromePermissionMode: skip_all_permission_checks`。这意味着这些目录下的 Claude Code 会话与内嵌浏览器操作不逐项询问；若这些目录里的文件或网页内容包含提示注入，可能被用于自动执行命令/修改文件。这是本地授权风险，不是 Anthropic 遥测泄露。
- `claude_desktop_config.json` 未设置 `telemetry.disableEssential` / `disableNonessential` / `disableNonessentialServices`，所以桌面端自身仍认为遥测开启；目前靠 Privacy Guard 在网络层强制拦截。若想「双保险」，可在配置中补上这三个开关（本次审计同样没有改动任何 Claude 配置）。

### 11.7 结论（第二轮）

- Privacy Guard 重启后工作正常，三条遥测通道（事件日志、Datadog RUM、崩溃上报）已被实际拦截并在 UI/日志中可见。
- 静态与运行期复查**没有发现新的隐蔽遥测通道、隐藏截屏、浏览器密码/Cookie 窃取或辅助二进制外联**；Sentry 仍作为本地 breadcrumb 记录器运行但不外发。
- Privacy Guard 1.0.0 时尚未覆盖的残余面为：① 自动更新检查（`api.anthropic.com` / `releases.claude.com`）；② 连接器图标请求 Google（本机未启用连接器）；③ 听写 WebSocket（默认关闭、本机无活动、3p 下地址为 `app://localhost`）；④ OTLP 审计导出（未配置、未运行）；⑤ Claude Code 子进程（由环境变量与 CLI 设置关闭）。①②③④ 已在 Privacy Guard 1.1.0 中扩展拦截，见 11.8；⑤ 仍由环境变量与 CLI 设置关闭。
- 真正需要用户留意的是**本地明文数据与高权限配置**：`~/.claude/projects` 的完整对话明文、`local-agent-mode-sessions`/`claude-code-sessions` 中的首条提示与个人资料、Sentry 本地 breadcrumb，以及已开启的 `bypassPermissions`。这些都不属于外发泄露，但建议按需清理或收紧权限。

### 11.8 Privacy Guard 1.1.0 扩展拦截（2026-12-28 晚）

已将 11.3 列出的残余出站通道纳入 Privacy Guard（`builtin-plugins/privacy-guard/`，版本 1.0.0 → 1.1.0）：

| 新通道 | 匹配规则 | 说明 |
| --- | --- | --- |
| `updater` | Anthropic 域名下的 `*/api/desktop/*/*/update` 与 `/api/desktop/linux/*` | 只拦截更新源检查；`downloads.claude.ai` 上的核心下载（模型目录、VM/CLI 包）不拦截 |
| `favicons` | `www.google.com` / `google.com` 的 `/s2/favicons`，`*.gstatic.com` 的 `/faviconV2` | 连接器域名不再发给 Google |
| `dictation` | `*/api/ws/speech_to_text/voice_stream` 与 `/v1/desktop/dictation/ticket` | 覆盖 WebSocket 升级与票据请求 |
| `otlp` | `/v1/desktop/otlp/*` | 覆盖组织策略开启时的 OTLP 审计导出路径 |

实现要点：

- 七个通道默认全部开启（`enabled:true, observe:true`）；1.0.0 写入的旧设置缺少新通道字段时，启动时自动补齐为开启并保存。
- 新增 `electron.net.WebSocket` 构造钩子（direct hook）：被拦截的 WebSocket 不会建立连接，返回一个在下一 tick 触发 `error` 与 `close(1006)` 的占位对象，并记录 `source: websocket` 日志；未命中规则的连接原样交给原生 `net.WebSocket`。
- `session.webRequest` 的三个分发器改为在打补丁时**立即注册**（不再等待 Claude 自己注册 `onBeforeRequest`），仍通过 `matchFilter` 组合 Claude 的监听器；WebSocket 升级请求（`resourceType` 为 `webSocket`）也会被取消。
- 拦截响应：`net.fetch` / `net.request` 统一返回合成的 `200 {}`（RUM 仍为 202）；`webRequest` 返回 `{cancel:true}`；`crashReporter` 强制 `uploadToServer:false`（未变）。
- UI 更新：设置页现为 9 个开关（总开关 + 7 通道 + 记录开关），新增 4 个通道行、4 个概览卡片、4 个筛选选项，并增加 `net.WebSocket` 挂载状态徽章；中/英/繁三语文案同步。

验证结果（2026-12-28 晚）：

- 单元测试：`node --test tests/privacy-guard.test.cjs` 20/20 通过；全量测试 49 项中 48 通过、1 项跳过（既有跳过项）、0 失败。
- 真实 Electron 41.2.1 集成测试：30/30 通过。新增检查包括 `net.fetch` 拦截 updater / Google favicon / gstatic / OTLP / dictation ticket 并返回 200 `{}`、`net.request` 行为保持、渲染进程 WebSocket 语音地址被 `webRequest` 取消（服务器 0 连接，客户端 `close:1006`，日志记录 `channel=dictation, blocked=true`）。Electron 41 尚无 `electron.net.WebSocket`（Claude 使用的 Electron 45 才有），该构造钩子由单元测试以假类验证。
- 设置页渲染进程测试：21/21 通过（9 个开关、新通道行、一键永久拦截写入全部 7 通道、筛选/清空/英文页正常）。
- 已同步安装到便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/`（7 个文件与仓库逐字节一致）；安装器已重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,616,320 字节，SHA-256 `d7f3a6d1290c05ab69fb32bc60bda3eae50f51fa18011a646f71f572e32b224f`，已确认内嵌 `Auto-update checks` / `OTLP event export` / `net.WebSocket` 等新字符串。
- **用户重启后的实测核对（2026-12-29T09:45Z / 本地 01:45，pid 13152，Electron 45.8.2）**：
  - `plugin-host.log`：`boot host=1.3.2`，`plugin privacy-guard: version=1.1.0 loaded=true`，`loaded 3/3 plugin(s)`；`initialized: netFetch=true netRequest=true netWebSocket=true crashReporter=true env=true blocking=on`；`ready: blocking=on channels=eventLogging,rum,crash,updater,favicons,dictation,otlp observe=on hooks: fetch=true request=true websocket=true webRequest=true crashReporter=true env=true`。`electron.net.WebSocket` 在真实 Electron 45 中存在且已被挂钩（`netWebSocket=true`）。
  - 1.0.0 写入的旧设置（仅三个通道字段）被识别为未初始化，启动时自动写入七个通道全部开启的默认值（日志 `stored permanent defaults: block all telemetry channels`）；`plugin-host.json` 现为 7 个通道全部 `true`。
  - 09:45–10:03Z 实际拦截：事件日志 `fetch` 3 次 + `request` 3 次、RUM `fetch` 3 次；**10:03:34–35Z 真实更新检查被拦截**：`blocked fetch HEAD/GET api.anthropic.com/api/desktop/win32/x64/msix/update [updater]`（#1–#3）。`main.log` 同一时刻记录 `[updater] Checking for updates` → `[updater] Auto-update error: Error: Invalid releases format. Expected 'url' string property.`（合成 `200 {}` 不是合法更新源，属于预期结果，说明检查已被拦下且不会下载更新）。
  - 渲染插件在 sender=1、sender=2 均已执行；本地 02:06:52 打开设置页后 `privacy-guard.getState` 每 2 秒轮询（截至 10:07Z 已 22 次），说明 1.1.0 设置页工作正常。
  - crash / favicons / dictation / otlp 四个通道暂无拦截记录，符合当前状态（crashReporter 已强制关闭、未配置连接器、听写默认关闭、OTLP 未配置）。
  - 采样时 `claude*.exe` 连接仍只有 `127.0.0.1:7890`（系统代理）与 `127.0.0.1:18766`（本地推理网关）。
  - 附带观察：同一会话中 `liteloader-home` 自动把插件宿主从 1.3.2 更新到 1.3.4（`used from the next start`），下次重启将由 1.3.4 加载插件。

### 11.9 系统代理监测核查与 Privacy Guard 1.2.0（2026-12-29）

**问题**：Claude Desktop 是否会监测系统代理？

**结论（已核实）**：会做一次**低粒度探测**，但只得到三个布尔标志的组合类别，不读取、不上报代理地址、端口或 PAC URL。结果以 `proxy_setting` 字段写进启动性能事件 `desktop_app_startup_perf`（走 EventLogging 通道，本机已被 Privacy Guard 拦截，事件未外发）。

证据：

1. 原生模块：`claude-native-binding.node` 导出 `readWindowsProxySetting`（JS 驼峰；二进制字符串含 `read_windows_proxy_setting` 与 `WinHttpGetIEProxyConfigForCurrentUser`）。在 Node 中加载临时副本实测：返回 Promise，解析为 `{autoDetect, pacAddress, fixed}` 三个布尔值；本机为 `autoDetect:false, pacAddress:false, fixed:true`。没有任何代理主机、端口或 URL 字段；`native-exports.txt` 中与 proxy 相关的原生导出只有这一个。
2. JS 调用点（app.asar `.vite/build/index.chunk-g9n7xkyr.js` @510）：`readLaunchProxySetting()` 在 `Jhn("1920057431")` 时返回 `null`，在 `u7t()` 时返回 `"pinned"`；否则调用 `readWindowsProxySetting()`，返回空则 `"unknown"`，否则按三个布尔拼成 `none` / `fixed` / `auto_detect` / `pac_address` 及 `+` 组合。
3. 唯一使用点（`.vite/build/index.chunk-f5dm9mwu.js` 启动性能代码）：`ae = x?.readLaunchProxySetting()`，随后 `proxy_setting:(ae&&await co(ae,kan))??null`，与 `proxy_answered_ms`、`proxy_direct`、`proxy_lookup_outcome`（来自 `session.resolveProxy` 的耗时 / 是否直连，不含地址）一起通过 `c("desktop_app_startup_perf", Ee, …)` 发送（`c` 即 `logEvent`）。同一文件另有事件字段说明表，把 `proxy_setting` 列为分类字段。
4. 本机 `%LOCALAPPDATA%\Claude-3p\logs\main.log`（2.1 MB，截至 2026-12-29T14:09Z）：`proxy_setting` 共 15 次 → 14 次 `'fixed'`、1 次 `'none'`；`proxy_answered_ms` / `proxy_direct` / `proxy_lookup_outcome` 各 15 次，全部为 `null`；全文没有 `systemProxy` 字符串，也没有代理地址（唯一命中 `7890` 的是进程内存日志的一个数字）；`[CCD] Resolved system proxy for Code sessions` 与 `[egress-proxy] pinned` 各 0 次。Sentry 本地 scope 无代理字段；`cli-diagnostics` 只有 `init_proxy_configured {duration_ms}`。
5. 渲染进程 `ion-dist.asar` 对 `readWindowsProxySetting` / `readLaunchProxySetting` / `proxy_setting` 0 命中；app.asar 中上述三个符号的全部命中即第 2、3 条所列位置。
6. 功能性代理代码（非遥测，不拦截）：`session.resolveProxy` 用于 Chromium 路由与启动预连接计时（`[bootPreconnect]`）；`resolveSystemProxyEnv` 给 Claude Code 子进程传 `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY`，`systemProxy` 只在内存中传给会话元数据，本地会话 JSON 文件 0 命中；`index.pre.js` 的 `--proxy-server` / `--proxy-pac-url` / `--proxy-bypass-list` 只在固定出口代理（`egress-proxy pinned`，本机未启用）时使用。本机 Claude 进程连接仍只到 `127.0.0.1:7890`（系统代理）与 `127.0.0.1:18766`（本地网关）。

**Privacy Guard 1.2.0 的禁止方式**

- 新通道 `systemProxy`（默认开启），共 8 个通道。拦截 `claude-native` 的 `readWindowsProxySetting` / `read_windows_proxy_setting`：被拦截时返回 `null`，`readLaunchProxySetting` 得到 `"unknown"`，启动事件中的 `proxy_setting` 只会是 `unknown`，并且根本不读取系统代理配置。
- 钩子实现（`hooks.cjs` 的 `installNativeProxyHook`）：先扫描 `Module._cache` 中路径含 `claude-native` 的已加载模块（anti-check 可能已先加载该原生模块），再链接 `Module._load`（调用原有 loader，兼容 anti-check 的加载钩子）；模块加载返回时若请求为 `@ant/claude-native`，或以 `claude-native-binding.node` / `@ant/claude-native/index.js` 结尾，则包装导出对象及其原型上的同名方法。
- 日志：每次被拦截的调用记录一条 `source:'native'`、`method:'READ'`、`url:'native://claude-native/readWindowsProxySetting'`、`channel:'systemProxy'`、`hostKind:'local'` 的本地条目（不是网络请求）；进程内首次额外写一行 `[privacy-guard] blocked native readWindowsProxySetting (returned no proxy configuration)`。
- 不改动：Chromium 自身的代理解析与路由、预连接计时、Claude Code 子进程的代理环境变量、固定出口代理参数（改动会断网或破坏本地网关）。这些功能性代理使用仍然存在。
- UI：设置页 10 个开关（总开关 + 8 通道 + 记录开关）；新增「Windows 系统代理探测」行、概览卡片「系统代理探测拦截」、「系统代理」筛选项与挂载徽章 `claude-native`；日志详情对 `native` 来源显示 `claude-native · 本机原生调用`。中 / 英 / 繁三语同步。

验证结果（2026-12-29）：

- 单元测试：`node --test tests/privacy-guard.test.cjs` 22/22 通过；全量测试 51 项中 50 通过、1 项跳过（既有跳过项）、0 失败。新增 2 个测试覆盖：被拦截返回 `null` 并记录条目、关闭通道后原样返回 Promise、原型上的 `read_windows_proxy_setting`、`Module._cache` 包装、`Module._load` 链接与重复安装幂等。
- 真实 Electron 41.2.1 集成测试：33/33 通过。新增检查：通过 `Module._load` 加载临时 `@ant/claude-native/index.js` 后被包装，拦截返回 `null` 且记录 `hostKind:'local'`，关闭通道后恢复返回 `{fixed:true}`；`hooks.nativeProxy=true`；`blockAllNow` 恢复 8 个通道。
- 设置页渲染测试：22/22 通过（10 个开关；原生行展开显示 `claude-native · 本机原生调用` 与 `已拦截 · 系统代理`；已拦截筛选 5 行；英文页 7 行；无控制台错误），截图检查布局正常。
- 已同步安装到便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/`（7 个文件与仓库逐字节一致）；安装器已重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,624,512 字节，SHA-256 `720fc75c725f8d3859dc3f2a66664e1225411ade1cd7a07374beca42308721c7`，已确认内嵌 `systemProxy`（7 处）、`readWindowsProxySetting`（3 处）、`Windows system proxy probe`（3 处）、`claude-native`（31 处）、`hookNativeProxy`（4 处）。
- **尚未在真实 Claude Desktop 内运行时核对**：采样时 Claude 于 2026-12-29T13:58:07Z 启动（host 1.3.4、electron 45.8.2、pid 22588），运行的是 1.1.0（`initialized: … env=true`，无 `nativeProxy`）；磁盘上的插件文件已于 14:05Z 换成 1.2.0。下次重启后应看到 `version=1.2.0`、`initialized: … nativeProxy=true …`、`ready: … hooks: … nativeProxy=true …`；`plugin-host.json` 中 7 通道的旧设置会被重写为 8 通道全部 `true`（日志 `stored permanent defaults: block all telemetry channels`）；若日志出现 `blocked native READ claude-native/readWindowsProxySetting [systemProxy] (#1)` 即说明真实调用已被拦截。

### 11.10 为什么前两轮漏掉了系统代理探测与网页分析；Privacy Guard 1.3.0（2026-12-29）

**漏检原因（对照前两轮实际用过的扫描方法）**

1. **扫描目标是 URL 主机，不是路径。** `deep-scan.cjs hosts` 只匹配 `https?://host` 与 `//host/` 形式；`readWindowsProxySetting` 不产生任何 URL，`/api/mojito/v1`、`/api/frame/track`、`/api/frame/telemetry`、`/api/organizations/*/experiences/track` 都是同源相对路径，主机只是 `claude.ai`（或本机 `127.0.0.1:18766`），所以主机清单里看不到它们。
2. **关键字表没有这些名字。** 第一轮 `patterns-telemetry.json`、第二轮 `deep-scan.cjs markers` 覆盖的是第三方遥测 SDK 与常见字段（sentry / datadog / statsig / growthbook / otlp / telemetry / crashReport / analytics …），没有 `proxy_setting`、`WinHttpGetIEProxyConfigForCurrentUser`、`readWindowsProxySetting`、`mojito`、`experiences/track`、`frame/track`、`ClientMetricsService`、`diagnostic_counts`。代理探测的结果字段 `proxy_setting` 是一个普通标量字符串，既不在主机清单也不在关键字表里。
3. **原生模块只做了"导出清单 + 分类"，没有逐个回溯调用点。** `native-exports.txt` 的 382 个导出里 `read_windows_proxy_setting` 被归入系统信息读取一档，没有像 `hardware_key_*`、`read_process_footprints` 那样追到 JS 调用点和上报字段；它是主进程懒加载 `maybeGetClaudeNative()` 后只调一次的函数，返回值只有三个布尔值，且 `main.log` 中只出现 `proxy_setting: 'fixed'`（无地址、无 URL、无 `proxy` 主机名），按 host/关键字扫描的 `logscan.cjs` 不会命中。
4. **网页层（`ion-dist.asar`）只查了主机与几个已知端点。** 第二轮对 ion-dist 做了 hosts/markers/apis 扫描（hcaptcha、doubleclick、datadog 等命中），但没有枚举同源相对路径中的分析上报端点，所以 `/api/mojito/v1`（带 `account`/`organization` 哈希、时区、语言、屏幕、UA、设备内存、网络 RTT、账号年龄分档、同意状态等事实字段）、`/api/frame/track`、`/api/frame/telemetry`、`experiences/track` 未被识别。这些请求在 3p 模式下由主进程的 custom-3p 处理器（`EVt` 路径白名单）决定是否转发到 Anthropic 主机；白名单不放行的路径在本机只会命中本地网关或 503，属于"设计上预留的转发面"。
5. **主进程裸 `fetch` 路径未单独核对。** 主进程代码绝大多数走 `electron.net.fetch`，但 Anthropic SDK 等以 `globalThis.fetch` 作为可注入默认值；之前只挂钩了 `electron.net.fetch`。

**本轮补做的全量扫描（可复现脚本在 `lab/audit-20.3155.2/`）**

- `native-usage.cjs`：把 382 个原生导出逐个转成驼峰方法名，在 app.asar 的 1015 个 `.vite/build/*.js` 中统计 `.<name>(` 调用点（命中 273 个导出，含全部 `cu_*`、`watch_voiceover_*`、`hardware_key_*` 等）。逐项核对后，**唯一把本机环境信息送往远端且此前未拦截的原生读取是 `read_windows_proxy_setting`**；其余（`read_process_footprints`、`read_thread_waits`、`read_busy_threads`、`read_main_thread_*`、`get_display_uuid`、`is_session_locked`、`is_speaker_muted`、`current_input_age_ms`、`subscribe_network_cost`、`read_registry_values`、`list_tcp_listeners`、`list_interface_addresses`、`read_trusted_roots` 等）只进入已有的 EventLogging 事件（已被拦截）或只用于本地功能；`hardware_key_*` 由 Anti Check 插件处理；`cu_*`/`sable_otter_*`/`watch_recorder_*`/`watch_voiceover_*` 只在用户启用 computer use 或语音输入时触发，本机 `accessibility_support` 为 `disabled`。
- `endpoint-scan.cjs`（对 app.asar 1216 个文本文件与 ion-dist.asar 6060 个 JS/HTML 文件）：枚举所有含 telemetry/track/rum/analytics/metrics/diagnostic/otlp/beacon 等关键字的字符串，以及 `keepalive:!0` / `sendBeacon` 调用。app.asar 新增命中 `/v1/desktop/diagnostic_counts`（主进程会话 API 转发端点，3p 下只到本地网关）、`ClientMetricsService/ReportMetrics`、`/v1/environment_providers/private/organizations/{org}/host_report`（会话主机能力报告，仅发往会话主机，不是 Anthropic）、`/api/organizations/{org}/experiences/track`（会话 API 转发清单内）；ion-dist 新增 `/api/mojito/v1`、`/api/frame/track`、`/api/frame/telemetry`、`experiences/track`、`/api/event_logging/v2/batch?for=experiment-exposure`（已在 EventLogging 规则内）、`ReportMetrics`；`/api/frame/track` 与 `/api/frame/telemetry` 内含 `event_name:"gallery_opened"`、`via`、`mode`、`journal`、`headerOrder` 等 UI 统计字段。
- 本机 `main.log`（15 次启动记录）：`experiences`、`diagnostic_counts`、`un-stubbed`、`otlp`、`mojito` 均为 0 命中；`custom-3p request forwarded` 只有 3 次 `/api/v2/rum`。说明这些端点在当前 3p 部署下没有实际外发到 Anthropic，但代码路径存在。

**Privacy Guard 1.3.0 变更**

| 变更 | 说明 |
| --- | --- |
| 新通道 `analytics`（第 9 个通道，默认开启） | 拦截 `/api/mojito/v1`（任意主机）、`/api/organizations/*/experiences/track`、`/api/frame/track`（含 `/api/frame/track/<uuid>`）、`/api/frame/telemetry`、`/claudeai-rpc/*ClientMetricsService/ReportMetrics`、`/v1/desktop/diagnostic_counts`；`decide` 对同源路径按 `claudeHost` 判定，因此 3p 模式经 `127.0.0.1:18766` 本地网关的同名路径也会被拦截；不匹配用户可见的分析页面 `/api/organizations/*/analytics/...` |
| `otlp` 通道扩充 | 增加按后缀匹配 `/v1/logs`、`/v1/traces`、`/v1/metrics`（任意主机），覆盖托管配置里自定义的 `otlpEndpoint`（`e_s()` 会把任意端点补成 `/v1/logs`） |
| 新钩子 `installGlobalFetchHook`（`nodeFetch`） | 包装主进程 `globalThis.fetch`（Node undici），与 `electron.net.fetch` 同一套 `decide`/`record`/合成响应规则，来源记为 `nodeFetch`、`global fetch (undici)`；日志 `initialized`/`ready` 增加 `nodeFetch=` |
| UI | 设置页 11 个开关（总开关 + 9 通道 + 记录开关）；新增「网页界面产品分析」行、概览卡片「网页分析拦截」、「网页分析」筛选与挂载徽章 `global fetch`；中/英/繁三语同步 |
| 不拦截（保持功能） | 用户可见的分析页面 `/api/organizations/*/analytics/*`、会话主机 `host_report`（只发本机网关）、`claude.ai` 主业务 API（`/api/organizations`、`/v1/messages` 等），以及所有非上述路径的同源请求只记录不拦截 |

验证结果（2026-12-29）：

- 单元测试：`node --test tests/privacy-guard.test.cjs` 23/23 通过（新增 `global fetch hook (undici) applies the same rules to main-process fetch`，分类测试覆盖 mojito / experiences/track / frame/track / frame/telemetry / ReportMetrics / diagnostic_counts / 自定义 OTLP 采集器路径与反例）；全量 52 项中 51 通过、1 跳过（既有跳过项）、0 失败。
- 真实 Electron 41.2.1 集成测试：38/38 通过（新增 `hooks nodeFetch`、`net.fetch web analytics mojito blocked`、`net.fetch ClientMetricsService ReportMetrics blocked`、`net.fetch custom OTLP collector blocked`、`global fetch analytics blocked`：真实 Node `fetch()` 调用被替换为 `200 {}` 并记录 `source=nodeFetch, channel=analytics`）。
- 设置页渲染测试（真实 Chromium）：23/23 通过（11 个开关、第 10 个通道行「网页界面产品分析」、`global fetch: 已安装` 徽章、一键永久拦截写入 9 个通道、筛选/清空/英文页正常），截图检查布局正常。
- 已同步到便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/`（7 个文件逐字节一致）；安装器重建为 `lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,628,608 字节，SHA-256 `4c78999a5afbf8d2f718ccf237577073a180f11d2dd6b09903509b0ffa1f520c`，内嵌 `analytics`（11 处）、`nodeFetch`（9 处）、`Web UI product analytics`（1 处）、`api/mojito/v1`（5 处）、`installGlobalFetchHook`（4 处）。
- **重启后实测核对（2026-12-29T14:26:43Z / 本地 06:26:43，pid 10120，host 1.3.4，Electron 45.8.2，Node 24.24.0）**：本会话进程是 Claude Desktop 的子进程，关闭桌面端会同时结束会话，因此由后台脚本 `lab/build/LiteLoaderCC-Installer/restart-verify.ps1` 延时执行「结束 WindowsApps 下的 10 个 Claude 进程 → 经 `shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude` 重新启动 → 采样 55 秒」，输出在 `lab/build/LiteLoaderCC-Installer/restart-verify.log`。结果：
  - `plugin privacy-guard: name=Privacy Guard version=1.3.0 main=main.cjs renderer=renderer.js loaded=true`，`loaded 3/3 plugin(s)`。
  - `initialized: netFetch=true nodeFetch=true netRequest=true netWebSocket=true crashReporter=true nativeProxy=true env=true blocking=on`；`ready: blocking=on channels=eventLogging,rum,crash,updater,favicons,dictation,otlp,systemProxy,analytics observe=on hooks: fetch=true nodeFetch=true request=true websocket=true webRequest=true crashReporter=true nativeProxy=true env=true`。
  - 真实拦截：`blocked native READ claude-native/readWindowsProxySetting [systemProxy] (#1)`（14:26:44.458Z）及 `blocked native readWindowsProxySetting (returned no proxy configuration)`；`blocked fetch POST claude.ai/api/event_logging/v2/batch [eventLogging]`、`blocked request POST claude.ai/api/event_logging/v2/batch [eventLogging]`、`blocked fetch POST claude.ai/api/v2/rum [rum]` 持续出现；14:24Z 起的 5 分钟内共拦截 `native READ` 2 次、`eventLogging` fetch 4 次 + request 6 次、`rum` 5 次。整个 `plugin-host.log` 中没有任何 `[privacy-guard]` 失败或错误行。
  - **Claude 自身的日志确认拦截生效**：`%LOCALAPPDATA%\Claude-3p\logs\main.log` 在 06:26:20 与 06:26:44 的 `[startup-perf]` 对象中记录 `proxy_setting: 'unknown'`（`proxy_answered_ms` / `proxy_direct` / `proxy_lookup_outcome` 仍为 `null`）。这是历史上首次出现 `'unknown'`（此前 14 次 `'fixed'`、1 次 `'none'`），对应两次 1.3.0 启动各一次 `blocked native READ …`——`readLaunchProxySetting()` 拿到 `null` 后返回 `"unknown"`，说明真实 Claude Desktop 的系统代理探测已被拦下。
  - 1.2.0 从未在真实环境运行过；磁盘换成 1.3.0 后 14:24:39 的首次启动（pid 2508）把 1.2.0 时期写入的 7 通道旧设置重写为 9 通道全部 `true`（日志 `stored permanent defaults: block all telemetry channels`），之后启动不再重写。渲染插件在 sender=1、sender=2 均已执行，设置页每 2 秒轮询 `privacy-guard.getState`，工作正常。
  - 用户在 14:27:23Z 通过设置页把 `updater` 通道关掉了（`setChannel` → `settings saved: … updater=off …`），因此 14:27:47 的启动（pid 25336，第二次实例启动因单实例锁退出，未执行启动代理探测）的通道列表不含 `updater`；`plugin-host.json` 当前为 `updater:false`，其余 8 个通道为 `true`。`updater` 拦截本身已在 10:03Z / 10:32Z 的 1.1.0 运行中验证（`blocked fetch HEAD/GET api.anthropic.com/api/desktop/win32/x64/msix/update [updater]`）。
  - 附带观察：每次启动约 60 秒后 `main.log` 出现 `[shell-page] the main window's own page lost its process { reason: 'killed', exitCode: 1 }`，20:07、01:46、02:31 的旧版本启动同样有，属 Claude 自身行为，与 Privacy Guard 无关。

### 11.11 系统代理探测结果伪装为「未检测到任何代理」：Privacy Guard 1.3.1（2026-12-29）

**官方「无代理」返回值（实测原生模块）**：`claude-native-binding.node` 的 `readWindowsProxySetting` 是普通 N-API 函数（描述符 `writable/enumerable/configurable` 均为 `true`，自有属性 `length,name,arguments,caller,prototype`，`String(fn)` 为 `function readWindowsProxySetting() { [native code] }`）。调用返回真正的 `Promise`，解析为普通对象 `{ autoDetect, pacAddress, fixed }`：键顺序固定 `autoDetect,pacAddress,fixed`，三个值都是布尔，属性描述符均为 `writable:true, enumerable:true, configurable:true`，原型为 `Object.prototype`，可扩展。本机当前系统代理开启，实测为 `{autoDetect:false, pacAddress:false, fixed:true}`；三个全 `false` 即官方「未检测到任何代理」的结果。把该结果交给从 app.asar 提取的真实 `index.chunk-g9n7xkyr.js` 的 `readLaunchProxySetting()`：全部假值映射为字符串 `"none"`，全假与混合假值（`fixed`）分别得到 `"none"` / `"fixed"`。

**1.3.1 变更**：

- `hooks.cjs` 的 `wrapNativeProxyTarget` 不再返回 `null`：被拦截时返回 `Promise.resolve({ autoDetect: false, pacAddress: false, fixed: false })`（新建普通对象，键顺序与描述符与原生一致），真实 Claude 代码会把它映射成 `proxy_setting: "none"`。
- 对导出的包装由普通函数改为 `new Proxy(原始原生函数, { apply, get })`：`apply` 只在拦截时替换返回值，未拦截时调用原生函数；`get` 让 `String(fn)` / `fn.toString()` 继续返回原生绑定的原文。`Object.getOwnPropertyNames(fn)`、`name`、`length`、描述符标志均与原生一致；不再在 addon 或函数上添加任何标记属性（已拦截目标/函数记录在模块内的 `WeakSet` 中）。
- 日志首次提示改为 `blocked native readWindowsProxySetting (returned no proxy detected: none)`；条目的 `bodyPreview` 为返回对象 JSON，`note` 说明返回「no proxy detected」且未读取 Windows 代理配置。
- UI：设置页日志详情对原生调用显示「返回值」标签与该 JSON，并显示固定说明「已向 Claude 返回「未检测到任何代理」（autoDetect=false, pacAddress=false, fixed=false → proxy_setting 记为 none）。未读取 Windows 代理配置。」；通道说明同步更新。中/英/繁三语同步。
- `plugin.json` 版本升至 `1.3.1`。

**验证（2026-12-29）**：

- 单元测试：`tests/privacy-guard.test.cjs` 23/23；全量 52 项中 51 通过、1 既有跳过、0 失败。新增断言：返回值为 `Promise`、`JSON` / 键顺序 / 描述符 / 原型与官方一致、`String(fn)` 保持原文、addon 不增加属性、未拦截原样返回。
- 真实 Electron 41.2.1 集成测试：38/38（`claude-native proxy read blocked and reports no proxy`：加载临时 `@ant/claude-native/index.js` 后返回 `{autoDetect:false,pacAddress:false,fixed:false}`，记录条目 `bodyPreview={"autoDetect":false,"pacAddress":false,"fixed":false}`；关闭通道后返回 `{fixed:true}`）。
- 设置页渲染测试（真实 Chromium）：23/23（展开原生行显示「返回值」与 `{"autoDetect":false,"pacAddress":false,"fixed":false}`、说明文字与 `已拦截 · 系统代理` 标签），无控制台错误。
- 真实 addon + 真实 Claude 映射代码核对（`lab/audit-20.3155.2/proxy-spoof-verify.cjs`，25/25 通过）：用 `claude-native-binding.node` 副本加载原生导出，再套用 `hooks.wrapNativeProxyAddon`；`readLaunchProxySetting()` 对真实导出返回 `fixed`，对伪装导出返回 `none`，与注入「全假官方无代理结果」的返回完全相同（`none` vs `none`）；伪装对象与真实 addon 返回对象键顺序、值类型、描述符、原型/构造函数一致；导出函数 `typeof`、`name`（readWindowsProxySetting）、`length`（0）、自有属性名（`length,name,arguments,caller,prototype`）、`String(fn)`、`fn.toString()` 与原生完全一致；addon 自有属性数前后均为 387、无新增标记；未拦截时返回真实结果 `{autoDetect:false,pacAddress:false,fixed:true}` 且不写日志。
- 已知的不可完全伪装点（如实记录）：Proxy 的 `Function.prototype.toString.call(fn)` 返回匿名的 `function () { [native code] }`（原生带函数名），Node 的 `util.types.isProxy(fn)` 为 `true`。对 app.asar 1206 个 JS 文件的扫描显示 Claude 未对 claude-native 导出调用这两项，也没有比较导出函数的身份；实际调用路径（`e.OMn()?.readWindowsProxySetting()`）只读取返回值。（这两点已在 1.3.2 中处理，见 11.12。）
- 已同步便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/`（7 个文件逐字节一致）；安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,632,192 字节，SHA-256 `0eb416376a4585965d835cc319784cfb5182bc8daa8703a9fa09bf3a2f53f561`，内嵌 `no proxy detected`（6 处）、`Returned value`（2 处）、`readWindowsProxySetting`（3 处）。
- **真实 Claude Desktop 重启后的端到端核对（2026-12-29T14:38:33Z / 本地 06:38:33，pid 2020，host 1.3.4，Electron 45.8.2）**：`plugin-host.log` 显示 `plugin privacy-guard: name=Privacy Guard version=1.3.1 … loaded=true`，`loaded 3/3 plugin(s)`；`initialized: netFetch=true nodeFetch=true netRequest=true netWebSocket=true crashReporter=true nativeProxy=true env=true blocking=on`；`ready: blocking=on channels=eventLogging,rum,crash,favicons,dictation,otlp,systemProxy,analytics observe=on hooks: fetch=true nodeFetch=true request=true websocket=true webRequest=true crashReporter=true nativeProxy=true env=true`（`updater` 为用户此前手动关闭，非本次变更）。14:38:35.314Z 真实拦截：`blocked native READ claude-native/readWindowsProxySetting [systemProxy] (#1)`，紧随 `blocked native readWindowsProxySetting (returned no proxy detected: none)`；随后 `blocked fetch/request POST claude.ai/api/event_logging/v2/batch [eventLogging]`、`blocked fetch POST claude.ai/api/v2/rum [rum]` 持续出现，无任何 `[privacy-guard]` 失败行。**Claude 自身 `main.log` 在 `2026-12-29 06:38:35` 的 `[startup-perf]` 对象中记录 `proxy_setting: 'none'`**——与 01:45:04 那次未加载代理钩子时的官方 `'none'` 字符串完全相同；本机系统代理实际为开启（原生 addon 实测返回 `{fixed:true}`，未拦截映射为 `'fixed'`），因此该 `'none'` 只能来自 1.3.1 的全假伪装返回值，端到端验证了 `readLaunchProxySetting()` 把伪装结果映射为「未检测到任何代理」。核对后已取消该次调度的后台重启脚本，未再重复重启。

### 11.12 代理字段用途、是否会产生「Clash」标签，以及导出函数剩余痕迹加固：Privacy Guard 1.3.2（2026-12-29）

**`none` 是干什么的（已核实）**：`readLaunchProxySetting()` 把 `readWindowsProxySetting` 返回的 `{autoDetect, pacAddress, fixed}` 映射成模式字符串：三者全 `false` → `"none"`；仅 `fixed` → `"fixed"`；仅 `pacAddress` → `"pac_address"`；仅 `autoDetect` → `"auto_detect"`，以及 `+` 连接的组合。`"none"` 表示「未检测到任何代理配置（无自动检测、无 PAC、无固定代理）」。主 bundle 中 `readLaunchProxySetting` 只有 1 处调用（启动性能采集），`proxy_setting` 只有 2 处出现（事件字段说明表 + 启动性能对象赋值 `proxy_setting:(ae&&await co(ae,kan))??null`），该值只进入 `desktop_app_startup_perf` 事件；事件走 EventLogging，Privacy Guard 默认拦截 `eventLogging`。本机 main.log 的 `proxy_setting` 历史：`fixed` ×14、`unknown` ×2（1.3.0 返回 `null` 期间）、`none` ×2（01:45:04 官方无代理值；06:38:35 为 1.3.1 伪装值）。

**同事件的其它代理字段**：`proxy_answered_ms: ve?.atMs ?? null`、`proxy_direct: ve?.direct ?? null`、`proxy_lookup_outcome: ye ?? null`，其中 `ve = X$t()` 读 `G$t`（`J$t(e)` 赋 `{atMs: Math.round(process.uptime()*1e3), direct: e}`），`ye = Z$t()` 读 `K$t`（`q$t()` 设为 `"pending"`，`J$t` 设为 `"direct"` / `"proxied"`，`Y$t()` 设为 `"failed"`）。唯一写入调用是启动预连接 `gsn()`：对主窗口 URL 调 `e.resolveProxy(n)`，只判断 `e.trim().toUpperCase()==="DIRECT"` 得到布尔值，从不保存或上报 PAC 字符串。本机 main.log 中这 3 个字段 18 次全部为 `null`，`[bootPreconnect]` 0 次（该路径未实际调用 `resolveProxy`）。

**其它 `resolveProxy` 调用点不进入遥测**：`_ko`（原生崩溃上传门控，返回非 DIRECT 即 `proxied=true`，Claude 会因此关闭原生崩溃上传，`GOo` 返回 `"proxy"`）、`rQn`（VM 可达性探测）、`bQn`/`K6`（固定出口代理检查）、`W6`/`proxyEnvFor`（为 Claude Code 子进程构造 `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY`）。PAC 字符串最多出现在本地 main.log 的 `[CCD] Resolved system proxy for Code sessions: ${a.url} (target ${r})`（`U.info`，仅当 Claude Code 会话请求系统代理时）；本机 main.log 中该行 0 次，`127.0.0.1:7890` 0 次（100 处 `127.0.0.1:<port>` 全部是 `[custom-3p] inference apiHost=http://127.0.0.1:18766/`；唯一的 `7890` 命中是 `[process-memory]` 的 `sys_free=7890MB`）。该行只写本地文件、不上报。

**不会因代理端口产生「Clash」标签（已核实）**：对 app.asar 与 ion-dist.asar 全量搜索 `clash`（不区分大小写）只命中 `name_clash` / `ssh_admin_mcp_name_clash` / `type_file_clash`、着色器变量 `clash`、跟踪保护域名表里的 `clashofclans*.com` 等无关项；Sentry 的 `setTag`/`setExtra`/`setContext` 附近没有代理相关调用；任何遥测字段都没有代理主机、端口或软件名。原版只会记 `proxy_setting: "fixed"`（已在本机 main.log 观察到 14 次）；只有 `gsn()` 实际运行时才可能再记 `proxy_direct: false` / `proxy_lookup_outcome: "proxied"`（本机从未出现）。

**1.3.2 变更（针对 Claude 不检查的剩余可观察痕迹）**：

- `hooks.cjs` 新增 `installNativeProxyDisguise(wrapped, original)`，在包装 `readWindowsProxySetting` / `read_windows_proxy_setting` 时启用两个只针对本插件包装函数的补丁：
  - `Function.prototype.toString` 换成 Proxy：对包装函数返回原生绑定原文 `function readWindowsProxySetting() { [native code] }`（`Function.prototype.toString.call(fn)`、`fn.toString()`、`String(fn)` 三者一致），对其自身和其它函数原样委托。去掉了 1.3.1 Proxy 的 `get` 陷阱，因此 `fn.toString === Function.prototype.toString` 现在为 `true`（1.3.1 是绑定后的另一个函数）。
  - `util.types.isProxy` 换成 Proxy：对包装函数（以及插件自身的两个伪装 Proxy）返回 `false`，对其他 Proxy 原样返回 `true`。
  - 两个补丁只在至少一个导出被包装时安装，不向 addon 或函数添加任何属性。
- 与 Claude 自身 Sentry 的 `FunctionToString` 集成（`index.pre.js`：`h0=Function.prototype.toString; Function.prototype.toString=function(...e){let t=np(this),n=_0.has(q())&&t!==void 0?t:this;return h0.apply(n,e)}`，`np(e)=e.__sentry_original__`）按两种顺序（插件先 / Sentry 先）模拟测试均通过：包装函数没有 `__sentry_original__` 时该集成把 `this` 原样交给 setup 时捕获的 `toString`，若捕获到的是本插件 Proxy 则仍返回原生原文；反过来本插件 Proxy 委托 Sentry 包装函数处理其他函数。
- `plugin.json` 版本升至 `1.3.2`。

**验证（2026-12-29）**：

- 单元测试：`tests/privacy-guard.test.cjs` 24/24（新增 `native proxy wrapper keeps the native binding introspection indistinguishable`，用真实内置原生函数 `Array.isArray` 作替身：`Function.prototype.toString.call` / `String` / `toString` 均为 `function isArray() { [native code] }`、`fn.toString === Function.prototype.toString`、`util.inspect` 一致、`util.types.isProxy` 为 `false`、无关 Proxy 仍为 `true`、`Function.prototype.toString` 与 `util.types.isProxy` 自身外观不变、无关函数源码不变、描述符标志不变）。全量 `node --test tests/*.test.cjs`：53 项中 52 通过、1 项既有跳过、0 失败。
- 真实 Electron 41.2.1 集成测试：39/39（新增 `claude-native proxy wrapper keeps native-looking introspection`）。
- 真实 addon + 真实 Claude 映射代码 `lab/audit-20.3155.2/proxy-spoof-verify.cjs`：32/32 通过（1.3.1 为 25/25；新增 toString identity、`Function.prototype.toString.call` 与原生完全相等、`util.inspect` 相等、`util.types.isProxy` 为 false、无关 Proxy 为 true、两补丁自身与无关函数不变；返回值与 `readLaunchProxySetting()` 映射仍为 `none` vs `none`）。
- Sentry 组合模拟 `lab/audit-20.3155.2/proxy-sentry-compose-test.cjs`：guard-first 9/9、sentry-first 9/9。
- 便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 7 个文件与仓库逐字节一致；安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,635,776 字节，SHA-256 `5863e5afa68bfce61d18e0fb1047f0e01c64aee924863ad90fdd3c50ab87a686`，内嵌 `no proxy detected`（6 处）、`Returned value`（2 处）、`readWindowsProxySetting`（4 处）、`PROXY_DISGUISED_PROXIES`（5 处）、`isProxy`（6 处）。
- 残余可检测点（如实记录）：补丁替换的是进程级全局对象；若某个模块在插件安装前把 `Function.prototype.toString` 或 `util.types.isProxy` 缓存到局部变量并一直调用缓存引用，仍会看到 Proxy 的匿名 native 文本 / `isProxy=true`。已核对 Claude 20.3155.2：app.asar 中唯一的 `types.isProxy` 调用是 Sentry `_wrap`/`_unwrap` 里的 `C.types.isProxy(e)`（调用时读属性），`Function.prototype.toString` 的 Sentry `FunctionToString` 集成在 setup 时捕获当前值（两种顺序均测试通过）；未发现其他缓存引用或身份比较。V8 内部调试接口不在 JS 可达范围。
- 真实 Claude Desktop 重启核对：2026-12-29 06:38 与 16:58 的两次重启加载了 1.3.2（plugin-host.log 显示 9 通道版本，`readWindowsProxySetting` 返回 none），导出函数伪装由上述脚本验证。

### 11.13 本机标识与设备信息伪装：Privacy Guard 1.4.0（2026-12-29）

**本轮发现（Claude 20.3155.2 仍可获取的本机信息，已逐项定位）**：

- **原生注册表读取 `claude-native` `readRegistryValues`**（同步，入参 `[{hive, keyPath, valueName}]`，返回 `[{key, value}]`，缺失值只有 `{key}`）：
  - `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid` 经 `_ys()` → `vys(e) = HMAC-SHA256(machineGuid.toLowerCase(), "linked-computer:" + e)` 取前 32 位十六进制得到 `machineId`，用于 `getLocalDeviceInfo`（`{deviceId, machineId, platform, displayName, registryRowId, homePath}`，通过 IPC RPC 暴露）及 DeviceRegistry / 多机关联。本机 main.log 中 DeviceRegistry 相关行 0 次（当前未激活），但读取能力一直在。
  - `HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion` 的 `BuildLabEx` / `UBR` / `EditionID` 经 `Y2n()` 只用于遥测元数据（`Z2n/$2n/t4n`）。
  - 其余注册表调用（主题、策略、云盘根目录、App Paths、Program Files、LogonUI、屏保、Chrome MCP host、`Uninstall`/`Packages` 更新列表、`HKCU` 关联）都是功能性的，必须放行。
  - 真实 addon 语义实测：`hive` 只接受精确的 `HKLM` 或 `HKEY_LOCAL_MACHINE`（小写 `hklm` 返回只有 `{key}` 的空结果）；`keyPath` 与 `valueName` 大小写不敏感；返回的 `key` 原样保留调用方传入的大小写；非数组 / 缺字段时抛原 addon 自己的错误。本机真实值（已脱敏）：`MachineGuid=<本机 GUID>`、`BuildLabEx=<本机构建串>`、`UBR=<本机 UBR>`、`EditionID=Professional`、`CurrentBuild=<本机构建号>`、`DisplayVersion=<本机版本>`、`ProductName=Windows 10 Pro`、`InstallationType=Client`。
- **`node:os` 读取**：`os.cpus()` 的 CPU 型号进入 `jyn()` 的遥测 `cpu_model`（以及诊断/支持包显示、artifact app 的 `os.info`，未安装 artifact app），核数用于 `availableParallelism?.() ?? cpus().length`；`os.hostname()` 经 `n6s()` 成为设备显示名 / 远程控制 `machineName`（回退值 `Claude Desktop (Windows)`）。本机真实主机名（已脱敏）。`os.cpus` 为 JS 函数，`os.hostname` 为 Node 的 `wrappedFn` 包装（带自有 `Symbol.toPrimitive` 与 `withoutStackTrace`，都会绕过替换后的 `os.hostname` 直接调用真实绑定）。
- **功能性 Anthropic 请求携带的设备请求头**：`qkt()` = `{...Jkt(), "anthropic-client-app", "anthropic-client-version", "anthropic-client-device-class", "anthropic-client-total-memory-gb"}`；`Ykt()` = `{"anthropic-client-os-platform", "anthropic-client-os-version"}`；`Jkt()` = `{"anthropic-client-platform": "desktop_app"}`。GrowthBook `/api/desktop/features` 经 `net.fetch` 发送上述头并附加 `anthropic-device-id: Xpe(mp())`（`mp()` 读 `userData/ant-did`，本机 base64 解码为 UUID，已脱敏）；`qkt()` 同时导出为 `qxn` 供云会话、计划任务、`quick_write`、CCR API 使用；`/v1/oauth/{l}/authorize` POST 也带 `anthropic-device-id`；云会话/计划任务/会话主机 API 还带 `anthropic-client-timezone`。`fp = Ukt(totalmem)`：`<6e9→"le4"`、`<12e9→"8"`、`<2e10→"16"`、否则 `"gt16"`；`Wkt = round(totalmem/1024**3)`。
- **更新检查查询串**：`UBr()` 生成 `device_id=<mp()>&version=<appVersion>&os_version=<process.getSystemVersion()>`（可带 `maxVersion`）。用户此前关闭了 `updater` 通道（放行更新检查），因此该请求会真实发出并携带 `device_id` 与真实系统版本。
- **未改动的项（用户确认 / 功能性原因）**：原生诊断探针 `read_process_footprints`、`read_thread_waits`、`read_busy_threads`、`read_main_thread_stack`、`read_main_thread_modules`（启动性能/卡顿管理）按要求不动；`process.getSystemVersion()`、`os.release()`、内存/GPU 查询、`os.userInfo()`/`homedir()`、网卡列表、`anthropic-client-timezone` 未伪装（部分为功能必需；系统版本已在请求头与更新查询中替换）。

**1.4.0 变更（按用户四项选择：全部伪装 / 统一替换为通用值 / 诊断探针不动 / 更新检查关闭但去掉 `device_id`）**：

- `logic.cjs`：`CHANNELS` 增加第 10 个通道 `deviceInfo`（默认开；旧设置缺少该键时 `isInitialized=false`，`normalizeSettings` 保留原有 `updater:false` 等选择并补 `deviceInfo:true`）。新增 `DEVICE_SPOOF`（`osVersion 10.0.19045`、`memoryGb 8`、`deviceClass 8`、`cpuModel Generic x64 Processor`、`hostname DESKTOP-8H2K4Q1`、`buildLabEx 19045.1.amd64fre.vb_release.191206-1406`、`ubr 3803`、`editionId Professional`、`currentBuild 19045`、`displayVersion 22H2`、`productName Windows 10 Pro`、`installationType Client`）、`deviceHeaderReplacement()`、`neutralizeUpdaterUrl()`（删除 `device_id`、`os_version` 改为 `10.0.19045`，保留 `version`/`maxVersion`）。
- `hooks.cjs`：
  - `deriveDeviceIdentity(seed)`：以安装种子做 SHA-256 生成稳定的 UUID v4 形假 `fakeMachineGuid` 与 `fakeDeviceId`（本机种子取自 `userData/ant-did` base64 解码值；缺失时回退固定种子 `privacy-guard`）。`main.cjs` 在初始化时读取种子并通过 `hookOptions.deviceIdentity` 传入。
  - 原生注册表包装：`wrapNativeRegistryTarget` / `wrapNativeRegistryAddon`，并纳入 `wrapNativeProxyAddon` 与 `installNativeProxyHook`（`Module._cache` 扫描 + `Module._load` 链式包装同时覆盖代理与注册表导出）。`readRegistryValues` / `read_registry_values` 用 Proxy 包装：`deviceInfo` 开启时，匹配的 `MachineGuid` 与 `CurrentVersion` 字段直接返回伪装值、不调用真实 addon；未匹配项（功能性注册表读取）原样交给真实 addon；混合调用按原顺序合并；小写 hive 等原 addon 不接受的形式继续走真实 addon 以保持返回形状一致；非法输入仍抛原 addon 的错误；沿用 1.3.2 的伪装（源码文本、`fn.toString` 身份、`util.types.isProxy=false`）。每次命中记录一条 `source:"native"`、`channel:"deviceInfo"`、`url:"native://claude-native/readRegistryValues"` 的日志（含 `{key, value}` 返回值）。
  - `node:os` 包装：`installOsInfoHook` 用 Proxy 替换 `os.cpus` 与 `os.hostname`（`os.cpus()` 每项 `model` 改为 `Generic x64 Processor`，核数/speed/times 保留；`os.hostname()` 返回 `DESKTOP-8H2K4Q1`；`Symbol.toPrimitive` 与 `withoutStackTrace` 也走同一伪装，`String(os.hostname)` 不再泄漏真实主机名；JS 函数原无 `Symbol.toPrimitive` 时不拦截，保持 `String(fn)` 源码文本）。同样登记到伪装集合，`name`/`length`/源码文本/`inspect`/`isProxy` 与原始函数一致。记录 `native://node-os/cpus`、`native://node-os/hostname` 两条 `deviceInfo` 日志。
  - 请求头替换：`installFetchHook`（`net.fetch` 与 `globalThis.fetch`）与 `installRequestHook`（`net.request`，含 `setHeader`）在放行的 Claude 域名请求上把 `anthropic-client-total-memory-gb` → `8`、`anthropic-client-device-class` → `8`、`anthropic-client-os-version` → `10.0.19045`、`anthropic-device-id` → 假 UUID；保留 app 版本、平台、capabilities、timezone、authorization 等其它头。支持 `init.headers` 的普通对象 / 数组 / `Headers` 实例（不修改调用方传入对象，重建新值）以及 `Request` 对象（就地改其可变 headers）；日志展示替换后的请求头，并在 `note` 写明被替换的头名。
  - 更新查询串清洗：`updater` 通道放行且 `deviceInfo` 开启时，`net.fetch` / `net.request` 将更新检查 URL 的 `device_id` 删除、`os_version` 替换为 `10.0.19045`（保留 `version`/`maxVersion`；支持字符串、URL、Request 对象与 `{url}`/`{path}` 形式），并在日志 `note` 标注。`updater` 通道开启时仍直接拦截（返回 200 `{}`）。
  - 新增 `deviceInfo` 日志条目的 `note` 与 `logOnce` 首行日志（`blocked native readRegistryValues (returned spoofed ...)`、`blocked node os.cpus ...`、`blocked node os.hostname ...`）。
- `main.cjs`：`readInstallSeed()` 读取 `userData/ant-did`；`hookOptions.deviceIdentity`；`hookStatus.osInfo`；`initialized` / `ready` 日志增加 `osInfo=`。
- `renderer.js`：新增第 10 行「本机信息伪装 / Local device info spoofing」及对应统计卡、筛选项、三语说明；`node os` 钩子徽标；`sourceLabel` 对 `host === 'node-os'` 显示 `node os`；更新 updater 提示与页脚范围。
- `plugin.json` 升至 `1.4.0`；README（插件与根 README 中英文）更新。

**验证（2026-12-29）**：

- 单元测试 `tests/privacy-guard.test.cjs`：32/32（新增 8 项：device spoof 辅助函数、`deriveDeviceIdentity`、`readRegistryValues` 伪装（含顺序/混合/大小写/错误/关闭通道）、`os.cpus`/`os.hostname` 伪装与伪装一致性、`Module._load`/缓存注册表包装、fetch 头替换（对象/Headers/数组/Request/非 Claude 域/关闭通道）、更新查询串清洗、net.request 头替换与更新查询串清洗）。全量 `node --test tests/*.test.cjs`：61 项中 60 通过、1 项既有跳过、0 失败。
- 真实 addon + 真实 `node:os` 验证 `lab/audit-20.3155.2/device-spoof-verify.cjs`：67/67 通过。覆盖真实 addon `readRegistryValues` 返回形状/键大小写/缺失值/小写 hive/错误信息一致、真实值不泄漏、混合调用功能项透传、`readWindowsProxySetting` 仍返回 none、`readRegistryValues` 与 `os.cpus`/`os.hostname` 的 `name`/`length`/源码文本/`inspect`/`isProxy` 一致、`String(os.hostname)` 与 `withoutStackTrace` 均返回伪装主机名、关闭通道恢复真实值。
- 真实 Electron 41.2.1 集成测试 `lab/privacy-guard-electron-test/main.js`：46/46 通过（原 39 项 + 7 项：`hooks osInfo`、`os.hostname`/`os.cpus` 伪装、os 包装自省一致性、os 日志条目、临时 `@ant/claude-native` 模块注册表伪装与日志；`blockAllNow` 期望改为 10 通道）。另修正测试自身：测试窗口销毁后 Electron 默认退出导致报告未写入，新增 `window-all-closed` 空监听（仅测试代码）。
- 真实渲染进程页面测试 `renderer-app/main.js`：25/25 通过（12 个开关、含「本机信息伪装」与 `node os` 徽标、`node os · 本机原生调用` 行详情；截图 `renderer.png` 已核对布局）。
- 便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 7 个文件与仓库逐字节一致（SHA-256 已核对）。便携 `plugin-host.json` 中现有设置仍为 9 通道（`updater:false`），首次重启时插件会保留 `updater:false` 并补 `deviceInfo:true`。
- 安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,664,448 字节，SHA-256 `16c6749ccbdf6853a699396441991063b467fa40d884aa941889bf3500a22620`；内嵌 `no proxy detected`（6）、`Returned value`（2）、`readWindowsProxySetting`（4）、`PROXY_DISGUISED_PROXIES`（8）、`isProxy`（8）、`Generic x64 Processor`（5）、`DESKTOP-8H2K4Q1`（5）、`neutralizeUpdaterUrl`（4）、`deviceInfo`（20）、`1.4.0`（1）。
- 残余与未覆盖（如实记录）：诊断探针按用户选择不动；`process.getSystemVersion()`/`os.release()`/内存/GPU/`os.userInfo()`/`homedir()`/网卡/时区未伪装；`claude-native` 的 `enumRegistryValues` 等其它注册表导出未包装（20.3155.2 中仅用于策略/更新列表/主题/云盘等功能性读取，不读 Cryptography/CurrentVersion）；若模块在插件安装前解构缓存了 `os.cpus`/`os.hostname` 会绕过包装（插件在 Claude 主 bundle 前加载）；假身份由本机 `ant-did` 派生、同一安装内稳定，缺失时回退固定种子；请求头替换只作用于放行的 Anthropic 域名请求（已知这些设备头只发给 Anthropic 域名）。
- 真实 Claude Desktop 重启核对（2026-12-29 18:38，新版本 20.10192.0.0）：见下方「版本更新与 1.4.0 真实生效核对」。

**版本更新与 1.4.0 真实生效核对（2026-12-29 晚）**：

- 17:18 旧版 20.3155.2 的更新检查（当时 1.3.2 已放行 updater、未伪装 device_id）返回更新并下载，Claude 自动升级为 **20.10192.0.0**（包目录 `C:\Program Files\WindowsApps\Claude_20.10192.0.0_x64__pzs8sxrjxfjjc`，`package.json` 版本 `20.10192.0`，Electron 45.8.2 / Node 24.24.0 未变）；旧包目录被移除，补丁随之失效。首次自动重注入（Patch Keeper）在更新过渡期失败：`无法生成 app.asar，failed to fill whole buffer`（更新完成后用同一安装器重建 `app.asar` 测试成功，确认是过渡期文件未稳定所致）。
- 18:38 重新注入成功：备份原版到 `LiteLoaderCC/backup/20.10192.0.0`，fuse `EnableEmbeddedAsarIntegrityValidation` 由 Enabled(1) 改为 Disabled(0)（`OnlyLoadAppFromAsar` 保持 1），写入 156.2 MB 带加载器的 `app.asar`（SHA-256 `c7b1a86aabe0fc9b94dc1e56ef6987b972407d948f37969c7d48319e24f8c3c7`），旧版本备份 20.3155.2.0 被清理；`app.asar` 头解析确认 `package.json` 的 `main = loader/plugin-loader.cjs`，`loader/` 下含 `plugin-loader.cjs`、`plugin-host/`、`liteloadercc.json` 等。
- 18:38:58 重启后 `plugin-host.log` 确认 **Privacy Guard 1.4.0** 加载：`initialized: netFetch=true nodeFetch=true netRequest=true netWebSocket=true crashReporter=true nativeProxy=true osInfo=true env=true`，`ready: ... channels=eventLogging,rum,crash,favicons,dictation,otlp,systemProxy,analytics,deviceInfo ... hooks: ... nativeProxy=true osInfo=true`；`plugin-host.json` 迁移结果 `{"enabled":true,"observe":true,"channels":{...,"updater":false,...,"deviceInfo":true}}`（保留 `updater:false`，新增 `deviceInfo:true`）。
- 新版本启动实测日志：`blocked native READ claude-native/readRegistryValues [deviceInfo] (#1..#3)`（首行 `returned spoofed BuildLabEx`）、`blocked node os.cpus (returned Generic x64 Processor)`、`blocked node os.hostname (returned DESKTOP-8H2K4Q1)`、`blocked native readWindowsProxySetting (returned no proxy detected: none)`，以及 event logging / RUM 拦截正常；privacy-guard 无报错，3/3 插件加载，渲染页 `getState` 正常轮询。
- 新版本 `app.asar` 快速扫描：`/api/event_logging` 8、`anthropic-client-total-memory-gb` 1、`anthropic-client-device-class` 1、`anthropic-client-os-version` 1、`anthropic-device-id` 7、`MachineGuid` 1、`readRegistryValues` 30、`BuildLabEx` 3、`readWindowsProxySetting` 1、`linked-computer:` 1、`/api/desktop/features` 2、`/api/v2/rum` 2、`/api/landfill` 4、`/v1/desktop/otlp` 2；更新 URL 构造仍为 `device_id=&version=&os_version=`（+`maxVersion`）。`read_process_footprints` 在新版本中为 0 次（诊断探针命名/实现有变化，按要求未处理）。尚未对 20.10192.0.0 做完整深度复查，以上仅为关键字核对。
- 更新检查行为观察：18:45:30 放行的更新检查（`deviceInfo` 开启，按你的选择删除 `device_id`、`os_version` 替换为 `10.0.19045`）被服务端返回 **HTTP 400**：通过 Electron `net.fetch` 复现确认响应为 `{"error":{"message":"device_id: Field required","type":"invalid_request_error"}}`；保留 `device_id` 时 `os_version=10.0.19045` 与真实版本均返回 200（返回最新 20.10192.0）。因此「删除 device_id」会使更新检查固定失败（不再下载更新，但也产生 updater 错误日志）；如需更新检查正常工作，可改为把 `device_id` 替换为由 ant-did 派生的假 UUID（与请求头一致），待决定。
- 注入辅助脚本：`lab/build/LiteLoaderCC-Installer/inject-and-verify.ps1`（本次使用；其中 `injected` 字段因只匹配字面路径误报 false，实际以 `app.asar` 头解析与 `ready` 日志为准，脚本检查条件已修正为匹配 `plugin-loader.cjs`）。

**11.14 Privacy Guard 1.4.1：更新检查 `device_id` 改为固定假 UUID（2026-12-29）**

- 背景：1.4.0 在 `updater` 放行时删除 `device_id`，服务端返回 HTTP 400 `{"error":{"message":"device_id: Field required","type":"invalid_request_error"}}`。按用户选择「改为假 UUID」，放行的更新检查不再删除 `device_id`，而是替换为由 `ant-did` 派生的同一个固定假 UUID（与 `anthropic-device-id` 请求头一致），`os_version` 仍替换为 `10.0.19045`，`version` / `maxVersion` 等其余参数原样保留。
- 代码变更：
  - `logic.cjs`：`neutralizeUpdaterUrl(url, deviceId)` 增加第二参数；`device_id` 存在时替换为 `deviceId`（缺失时才删除），`os_version` 存在时替换为 `10.0.19045`。
  - `hooks.cjs`：`net.fetch` 与 `net.request` 钩子在 `deviceInfo` 开启时先解析 `resolveDeviceSpoof(options)`，将 `spoof.deviceId` 传入 `neutralizeUpdaterUrl`；日志 `note` 改为 `updater query scrubbed: device_id -> fake UUID, os_version -> 10.0.19045`；文件头注释同步。
  - `plugin.json` 升至 `1.4.1`；`renderer.js` 三语 updater / deviceInfo 提示与 `README.md` 改为「device_id 替换为固定假 UUID」表述。
- 验证（2026-12-29 19:05–19:15）：
  - `tests/privacy-guard.test.cjs`：32/32 通过（更新 3 项断言：`neutralizeUpdaterUrl` 假 UUID 替换、fetch 放行更新检查 `device_id === fakeDeviceId` 且原值不泄漏、net.request 放行更新检查 `device_id === fakeDeviceId`）。全量 `node --test tests/*.test.cjs`：61 项中 60 通过、1 项既有跳过、0 失败。
  - 真实 Electron 41.2.1 集成测试 `lab/privacy-guard-electron-test/main.js`：46/46 通过；渲染进程测试 `renderer-app/main.js`：25/25 通过。
  - 更新端点真实探针（Electron `net.fetch`，`lab/audit-20.3155.2/updater-probe/fake-id-probe.js`）：使用由本机 `Claude-3p/ant-did` 派生的假 UUID（已脱敏）、`version=20.10192.0`、`os_version=10.0.19045` 请求 `/api/desktop/win32/x64/msix/update`，返回 **HTTP 200**，`currentRelease` 为 `20.10192.1`（与之前用其他假 UUID 的结果一致）。说明替换后的更新检查可被服务端正常处理；假 UUID 与本机真实 `device_id` 无关且稳定。
  - 便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 7 个文件与仓库逐字节一致（SHA-256 已核对）。
  - 安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,664,960 字节，SHA-256 `740f46d75c34c022a64cebedf40d6c0bec8368e7f73e30758d8a107d7e7bad0d`；内嵌 `neutralizeUpdaterUrl`（4）、`device_id -> fake UUID`（2）、`Generic x64 Processor`（5）、`DESKTOP-8H2K4Q1`（5）、`deviceInfo`（20）、`"version": "1.4.1"`（1）。
- 真实 Claude Desktop 重启核对（2026-12-29 19:07，当前 20.10192.0.0）：
  - `plugin-host.log` 确认 `plugin privacy-guard: ... version=1.4.1 ... loaded=true`，`initialized: ... nativeProxy=true osInfo=true env=true blocking=on`，`ready: ... channels=eventLogging,rum,crash,favicons,dictation,otlp,systemProxy,analytics,deviceInfo ...`，`loaded 3/3 plugin(s)`；`plugin-host.json` 保持 `updater:false`、`deviceInfo:true` 及其余 8 通道开启。
  - 启动实测：`blocked native READ claude-native/readRegistryValues [deviceInfo] (#1..#3)`（`returned spoofed BuildLabEx`）、`blocked node os.cpus (returned Generic x64 Processor)`、`blocked node os.hostname (returned DESKTOP-8H2K4Q1)`、`blocked native readWindowsProxySetting (returned no proxy detected: none)`；event logging / RUM 持续拦截；privacy-guard 无报错。19:09:42 `main.log` 出现 `[updater] Checking for updates`（`Update URL: https://api.anthropic.com`），此后没有出现 18:45:31 那种 `Auto-update error: Unexpected response status: 400` / `Invalid update or MSIX URL` 错误，说明假 UUID 替换后的更新检查已被服务端正常处理（放行的请求只记录在 Privacy Guard 内存/GUI 中，不写入 `plugin-host.log`）。
- 说明：`version` 仍是真实应用版本（更新检查需要它才能正常工作）；仅 `device_id` 与 `os_version` 被替换。若 Claude 后续升级到 20.10192.1 等新版本，Patch Keeper 会按既有机制重新注入；本版本 `app.asar` 的完整深度复查仍未做（仅关键字核对）。

### 11.15 Privacy Guard 1.4.2：修复安装种子读取（2026-12-29 晚）

- 复查发现：插件初始化时 Claude 尚未把 Electron 的 `userData` 切到 `%LOCALAPPDATA%\Claude-3p`（`loader.log` 在模块加载时记录 `userData=%APPDATA%\Claude`，该目录下没有 `ant-did`；真实安装 ID 在 `%LOCALAPPDATA%\Claude-3p\ant-did`）。因此 1.4.0/1.4.1 的 `readInstallSeed()` 实际读不到种子，回退为固定种子 `privacy-guard`，假 `fakeDeviceId` 为 `3a53fa0c-afc0-4e32-b6e2-fea3d4fe6be6`、假 `fakeMachineGuid` 为 `fc4f1d55-6e66-4d20-9043-d70b2ec40b8b`，而不是文档所写的由 `ant-did` 派生（已脱敏）。两者都是稳定假值、不泄漏真实信息，但与设计/文档不一致，且所有安装共用同一个假 UUID。
- 变更：`main.cjs` 的 `readInstallSeed()` 依次尝试 `app.getPath('userData')`、`CLAUDE_USER_DATA_DIR`、`%LOCALAPPDATA%\Claude-3p` 下的 `ant-did`；`plugin.json` 升至 `1.4.2`；插件 `README.md` 同步说明。其余逻辑不变。
- 验证：`tests/privacy-guard.test.cjs` 32/32；全量 `node --test tests/*.test.cjs` 60 通过 / 1 既有跳过；真实 addon + `node:os` 验证 `device-spoof-verify.cjs` 67/67；Electron 41.2.1 集成测试 46/46；渲染进程测试 25/25；便携目录 7 文件与仓库 SHA-256 一致；安装器重建 `liteloadercc-installer.exe` 10,665,472 字节，SHA-256 `fc0bc4dc992f069fefea7c83dc4ad70b8499b7432e4a67da83622a793e6fac59`（内嵌 `device_id -> fake UUID`、`Claude-3p`、`"version": "1.4.2"`）。
- 真实重启（19:34，20.10192.0.0）：`plugin privacy-guard: ... version=1.4.2 ... loaded=true`，`initialized: ... osInfo=true`，`ready: ... deviceInfo`，`loaded 3/3 plugin(s)`；注册表 / `os.cpus` / `os.hostname` / 代理探测伪装与 event logging / RUM 拦截日志正常，privacy-guard 0 报错；`Roaming\Claude\ant-did` 不存在、`Local\Claude-3p\ant-did` 为 base64(本机安装 UUID，已脱敏)，按新逻辑派生假 `fakeDeviceId` / `fakeMachineGuid`（已脱敏）。

### 11.16 Claude Desktop 20.10192.0.0 深度隐私复查（2026-12-29 晚）

复查对象：`C:\Program Files\WindowsApps\Claude_20.10192.0.0_x64__pzs8sxrjxfjjc\app`（`@ant/desktop 20.10192.0`，commit `35bae62d8dfb7e99f3f7794e6d95be862c94a78d`，2026-12-29T06:59:47Z），原始备份 `LiteLoaderCC/backup/20.10192.0.0/app.asar`（163,693,401 字节，SHA-256 `7067e6acdd545814b5cb635fbeb9ea563fbfb04bfd2028de96f2f33068896363`）；已注入 `app.asar` 163,765,371 字节（SHA-256 `c7b1a86aabe0fc9b94dc1e56ef6987b972407d948f37969c7d48319e24f8c3c7`，`main=loader/plugin-loader.cjs`，`loader/` 完整）。脚本与中间产物在 `lab/audit-20.10192.0.0/`（`extract-build.cjs`、`build-js/` 1050 个文件 59 MB、`deep-*.txt`、`endpoint-scan.txt`、`native-exports.txt`、`exports-probe.js`、`addon/claude-native-binding.node`、`strings-only-new.txt`、`host-diff.cjs`、`kw-compare.cjs`）。

**结论：20.10192.0.0 与 20.3155.2 是同一代码库的增量构建，未发现新的隐蔽遥测通道、浏览器数据/密码读取或新增的静默外发。** Privacy Guard 的 10 个通道仍覆盖全部已知外发面；新发现两处需处理的残留（见下）。

- 出站目的地表（主进程 `Om`）与 20.3155.2 完全一致：`vm-bundle`、`model-catalog`、`updater`、`crash-reports`、`datadog-rum`、`anthropic-telemetry`、`connector-favicons`、`artifact-sandbox`、`mcp-app-sandbox`、`spellcheck-dictionary`、`dictation`，主机常量（`claude.ai`、`api.anthropic.com`、`downloads.claude.ai`、`releases.claude.com`、`www.google.com`、`*.gstatic.com`、`*.claudeusercontent.com`、`*.claudemcpcontent.com`、`assets.claude.ai`、`redirector.gvt1.com`、`*.gvt1.com`、7 个 Datadog intake）均未变；新增可选的托管更新主机 `config.claude.com`（`autoUpdate.viaUpdatesHost`，本机配置为 `false`，仍走 `api.anthropic.com`）。
- 全 asar 文本扫描（1505 个文件）与旧版（1470 个）对比：第三方主机 182 vs 180，仅新增 `dev.azure.com`、`www.gstatic.com`（功能/CDN）；构建 JS 的 URL 主机 151 vs 147，新增 `dev.azure.com`、`www.gstatic.com`、`www.youtube.com`、`page.invalid`。第三方遥测 SDK 标记计数基本一致（Sentry/OTLP/Rollbar 等均为库内字符串或错误上报相关）；`endpoint-scan` 仅多出 `/operations:status-report`、`/product-management:metrics-review`（为内置 skill 的提示词，不是网络端点）。
- 主进程敏感调用对比：`readRegistryValues` 调用点 39 vs 39（注册表路径/值名一致：`Cryptography\MachineGuid`、`Windows NT\CurrentVersion` 的 BuildLabEx/UBR/EditionID、UAC/主题/云同步根目录/策略等）；`os.cpus()` 8 vs 8、`os.hostname()` 13 vs 13、`os.networkInterfaces()` 6 vs 6、`os.userInfo()` 11 vs 11、`getSystemVersion()` 28 vs 28；遥测元数据字段（`os_version/os_release/os_build/os_build_revision/os_edition/cpu_model/total_memory/free_memory/available_memory/device_class/process_*`、`install_id/app_session_id`）与旧版一致。`anthropic-*` 请求头 41 → 42，仅新增 `anthropic-chat-conversation-uuid`（发往会话 API 的 `melange/edit`、`dust/translate_card` 等功能请求）；`anthropic-client-timezone`、`anthropic-client-os-platform` 与旧版相同（见残留）。
- 遥测事件名 273 → 298（新增 25、无删除），新增项均为生命周期/更新/OAuth/配置类（`custom3p_config_relaunch_*`、`desktop_config_load`、`desktop_download_verified/checksum_mismatch`、`desktop_login_succeeded`、`desktop_oauth_v2_cache_*`、`desktop_open_external_failed`、`desktop_quit_*`、`desktop_update_*`、`lam_cli_plugin_oauth`、`lam_hipaa_*`、`lam_vm_*` 等），全部走已被 `eventLogging` 拦截的 `/api/event_logging/v2/batch`。GrowthBook 的 `desktop_feature_exposure` / `GrowthbookExperimentEvent`（含 cookie 读取的 `anthropic-device-id`、`ajs_anonymous_id`）与 `desktop_hybrid_growthbook_fetch` 在旧版即存在，同样经事件队列上传（被拦截）；`/api/desktop/features` 拉取仍带设备头，放行时由 `deviceInfo` 替换。
- 原生模块：新 addon SHA-256 `502f66a1...`（旧 `65c627bf...`），Electron 41 加载导出 394 vs 382（camelCase 对比）：移除 `cuAppDebugState`；新增 `AuthRequest`、`HeldFileLock`、`SavePathNote`、`SessionCopyControl`、`TreeWalk`、`canPauseProcesses`、`commandPriorityState`、`holdProcessId`、`lowerCommandsWhenBusy`、`readWindowlessCommands`、`setProcessPaused`、`takeProcessIds`、`watchHeadlessBrowsers`。新版本代码新使用的导出为 `holdProcessId`、`readVirtualMachineHosts`、`readWindowlessCommands`、`setProcessPaused`、`takeProcessIds`（进程优先级/暂停、VM 主机内存统计、祖先进程管理），均为功能性，未见新增采集外发。
- 新版本运行期：20.10192.0.0 仍在运行（19:34 重启后 pid 24896），Claude 进程 TCP 连接仅到 `127.0.0.1:7890`（系统代理）与 `127.0.0.1:18766`（本地推理网关）；`sentry/queue/queue-v2.json` 为 `[]`、无 `.dmp`；`main.log` 无 OTLP / password-manager 活动，`proxy_setting: 'none'`（伪装生效）；`claude_desktop_config.json` 无 telemetry 禁用键（仍依赖 Privacy Guard 网络层拦截）。
- 新版本新增功能核查：1Password 密码填充（`/v1/code/password-manager/device/*`，含 `/events` 诊断上报：`app_version/os_version/arch/build/app_session/dropped/kind/run/lines{at_ms,level,line,word,ms,step,failed_step,count,detail*,onepassword_code}`）在 Windows 为 `not_macos` 禁用，且诊断上报需 `third_party_analytics` 同意与特性开关；`locationMetadataEnabled` 仅控制是否把时区（coarse location metadata）提供给 Claude（Settings → Privacy 可关，本机未在托管配置中启用）；`claude-science` 相关仅为内置插件/沙箱脚本；未发现新的遥测路径。
- 发现的残留问题：
  1. **缓存的真实计算机名（新发现，未自动修改）**：`claude_desktop_config.json` 的 `preferences.remoteToolsDeviceName` 为 `"<本机真实主机名>"`（已脱敏），是早期版本在 `os.hostname` 伪装生效前写入的缓存。`n$c()` 优先复用该缓存（`sp("remoteToolsDeviceName")`），只有缓存为空时才调用 `os.hostname()`；该值用于远程工具/远程控制桥接：`wss://bridge.claudeusercontent.com/devices/<org>_<account>/<name>/bridge` 的 URL 路径，以及连接消息里的 `device_name`。当前 `main.log` 无远程桥接活动，但一旦启用该功能会把真实计算机名发给 Anthropic 桥接服务。建议清理或改为 `desktop-8h2k4q1`（需用户同意后修改 Claude 配置并重启）。
  2. `anthropic-client-timezone`（真实时区）仍随计划任务、云会话、本地导入、云任务等请求发往 Anthropic/会话主机（旧版即存在，功能性字段；按此前决定未伪装，以免影响定时任务/云会话时区语义）；`anthropic-client-os-platform`（`win32`）未替换；`os.userInfo().username` 仍用于 OTLP `process.owner` 与自定义 3p 主体身份（OTLP 未启用）；`process.getSystemVersion()` / `os.release()` / 内存 / GPU / 网卡等按此前决定保持真实以保证功能；诊断探针未动。
  3. 已知但非本机启用：1Password 诊断上报、OTLP 审计导出、听写 WebSocket、连接器图标、Claude Code 子进程遥测（由环境变量与 CLI 设置关闭）。
- 结论：未发现需要新增拦截通道的新泄露；20.10192.0.0 下 Privacy Guard 1.4.2 工作正常。唯一建议立即处理的是清除缓存的真实计算机名 `remoteToolsDeviceName`。

### 11.17 Privacy Guard 1.5.0：GUI 可选时区伪装、全部本地缓存清理与重启核对（2026-12-29 晚 / 2026-12-30 04:10 UTC 重启）

按用户要求实现：在 Privacy Guard GUI 中直接选择伪装时区（不修改 Windows 实际时区），深入覆盖主进程、渲染页面、子帧、Worker 与 `anthropic-client-timezone` 请求头；清理之前所有本地缓存与缓存的真实计算机名；最后重启 Claude Desktop 核对。

**实现变更**：

- `logic.cjs`：新增 `DEFAULT_TIMEZONE = 'UTC'`、`TIMEZONES`（60 个常用 IANA 时区，GUI 下拉列表）、`isValidTimezone()`（任意有效 IANA 名称均接受，非法回退 `UTC`）与 `normalizeTimezone()`；`normalizeSettings()` 增加 `timezone`；`isInitialized()` 要求 `timezone` 为字符串（1.4.x 旧设置首次启动会补 `timezone:'UTC'`，保留 `updater:false` 等原选择）；`deviceHeaderReplacement()` 增加 `anthropic-client-timezone` → 所选时区（默认 `UTC`）。
- `hooks.cjs`：`resolveDeviceSpoof()` 增加 `timezone`；新增 `installTimezoneHook(options, env, intl)`：设置 `process.env.TZ`（Node/Electron 立即生效，子进程继承；关闭通道时恢复原值或安装时捕获的真实时区），并用 Proxy 包装主进程 `Intl.DateTimeFormat`，在未显式指定 `timeZone` 时注入当前所选时区（支持运行时切换，`apply` 调用也构造实例）；`resolveDeviceSpoof` / 现有 fetch、net.request 请求头替换自动覆盖 `anthropic-client-timezone`。
- `main.cjs`：新增 `setTimezone` RPC（校验 IANA，保存并立即生效）；`blockAllNow` 保留当前时区；`viewState` 暴露 `settings.timezone`、`timezones`、`timezoneActive`；`hookStatus.timezone` 与 `ready` / `initialized` / `settings saved` 日志记录时区与钩子状态。时区功能由 `deviceInfo` 通道控制（默认开启）；关闭通道时主进程恢复真实时区，请求头不再替换。
- 渲染层注入：
  - 新增 `timezone-mainworld.js`：自包含的 `Date` / `Intl` 主世界覆盖，支持 `Intl.DateTimeFormat().resolvedOptions().timeZone`、`getTimezoneOffset()`、本地 getters/setters、`new Date(y,m,...)`、本地 ISO 日期时间构造与 `Date.parse`、`toString` / `toTimeString` / `toDateString`、`toLocale*`、显式 `timeZone` 选项保持有效；`zone=null` 或真实时区时恢复/委托原生行为。
  - 新增 `timezone-preload.cjs`：通过 `session.registerPreloadScript` 注册到每个 session 的主框架；同步 IPC 从主进程获取当前时区与主世界函数源码，在页面脚本执行前经 `contextBridge.executeInMainWorld` 注入；监听 `privacy-guard:timezone:update` 实时更新。
  - `main.cjs` 通过 `web-contents-created` 监听 `frame-created`（子帧内联脚本前注入）、`did-frame-navigate` / `did-frame-finish-load`（子帧导航后补注入），并在受信任 Claude 页面（`https://claude.ai`、`https://claude.com`、`app://localhost`、`claude-ui://bundle`）加载完成后附加 `webContents.debugger` 发送 `Emulation.setTimezoneOverride`（原生覆盖 Worker 与后续帧；若已有其他调试器则跳过并记录，不抢占）；实时切换时同步更新主世界、子帧与 CDP。
- `renderer.js`：三语新增「伪装时区 / Spoofed time zone / 偽裝時區」下拉选择行、`时区` 钩子徽标与说明；更新 `deviceInfo` 说明包含时区与 `anthropic-client-timezone`；`plugin.json` 升至 `1.5.0`；插件与根 README 同步。
- 一次性缓存清理脚本 `lab/privacy-guard-cleanup/cleanup-caches.cjs`（由 `restart-verify.ps1` 在 Claude 停止后、启动前调用）：清理 `Claude-3p` 与 `Claude-Data\<配置目录>` 两个配置目录的 Chromium/Electron 缓存（Cache、Code Cache、GPUCache、GPUPersistentCache、Dawn*、GrShaderCache、ShaderCache、Shared Dictionary、DIPS/DIPS-wal、Session Storage、blob_storage、WebStorage、Extension State、VideoDecodeStats、shared_proto_db、fcache、declarative_performance_observer.db*）、Crashpad、model-catalog、Sentry 本地缓存与历史 logs；并删除两份 `claude_desktop_config.json` 的 `preferences.remoteToolsDeviceName`。保留登录与用户数据（Network cookies、Local Storage、IndexedDB、local-agent-mode-sessions、claude-code-sessions、ant-did、Claude Code 二进制等）。报告写入 `lab/privacy-guard-cleanup/report.json`。

**验证**：

- 单元测试 `tests/privacy-guard.test.cjs`：33/33 通过（新增/更新：时区默认值/校验/归一化、1.4.x 旧设置迁移、`anthropic-client-timezone` 头替换（fetch 与 net.request）、`installTimezoneHook` 的 TZ 环境与 Intl 注入/切换/恢复）。全量 `node --test tests/*.test.cjs`：62 项中 61 通过、1 项既有跳过、0 失败。
- 真实 Electron 41.2.1 集成测试 `lab/privacy-guard-electron-test/main.js`：57/57 通过（新增 11 项：默认 UTC、主进程 `process.env.TZ` / Intl / Date 时区切换、非法时区拒绝、渲染主框架与子帧在页面脚本前即看到 Asia/Tokyo、实时切换到 America/New_York、关闭 `deviceInfo` 主进程与渲染层恢复真实时区、重新开启恢复所选时区、`blockAllNow` 保留时区）。
- 真实渲染进程页面测试 `renderer-app/main.js`：30/30 通过（新增时区下拉选项/默认值/切换调用 `setTimezone`/状态更新/确认提示/切回 UTC，`时区` 钩子徽标；日志筛选选择器改为按 `data-pg-focus` 区分时区与日志下拉）。
- 额外边界探针（Electron 41）：`Intl.DateTimeFormat()` 无 `new` 调用、显式 `timeZone`、`supportedLocalesOf`、`toDateString` / `toTimeString` / `toLocale*`、`new Date(y,m,...)`、本地 ISO 构造与 `Date.parse`、`setHours` / `setDate`、`instanceof` / `Object.prototype.toString`、无效日期均符合所选时区。
- 便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 9 个文件（含 `timezone-mainworld.js`、`timezone-preload.cjs`）与仓库逐字节一致（SHA-256 已核对）。
- 安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,705,408 字节，SHA-256 `fb427ee020c930d254256de8e234459b02ef5aad5d03d7e876bdb968ce7c2248`；内嵌 `"version": "1.5.0"`（1）、`timezone-preload.cjs`（3）、`timezone-mainworld.js`（4）、`anthropic-client-timezone`（10）、`Emulation.setTimezoneOverride`（3）、`privacy-guard:timezone:get`（2）、`device_id -> fake UUID`（2）、`Claude-3p`（3）、`deviceInfo`（24）。
- 缓存清理（2026-12-30T04:10:02.470Z）：`report.json` 记录 42/42 项已删除、49,568,365 字节、273 个文件、0 错误；两份配置均移除 `preferences.remoteToolsDeviceName`（未保留原值）。保留的登录/用户数据未被清理。
- 真实 Claude Desktop 重启核对（`restart-verify-result.json`，`startedAt 2026-12-29 20:09:36` 本地 = 04:09:36 UTC；新进程 pid 9676，启动 20:10:03 本地 = 04:10:03 UTC）：
  - `plugin-host.log`：`plugin privacy-guard: ... version=1.5.0 ... loaded=true rpc=[getState, setEnabled, setChannel, setObserve, blockAllNow, setTimezone, clearLog]`，`loaded 3/3 plugin(s)`；`initialized: ... osInfo=true timezone=true env=true blocking=on tz=UTC`；`ready: ... channels=eventLogging,rum,crash,favicons,dictation,otlp,systemProxy,analytics,deviceInfo observe=on timezone=UTC hooks: ... osInfo=true timezone=true env=true`；`timezone CDP attach skipped` 为 0（主窗口受信任页面调试器覆盖已附加成功或未报错）；privacy-guard 无报错（仅既有的 anti-check `payload-error` 两行，与本插件无关）。
  - `plugin-host.json`：`{"enabled":true,"observe":true,"channels":{...,"updater":false,...,"deviceInfo":true},"timezone":"UTC"}`（保留 `updater:false`，新增 `timezone:"UTC"`）。
  - 主进程时区实证：清理后新建的 `Claude-3p/logs/main.log` 首行时间戳为 `2026-12-30 04:10:03`（UTC），与本机真实时区（UTC-8，应为 20:10:03 前一天）不同，证明主进程 `TZ=UTC` / Intl 伪装在真实 Claude Desktop 中生效；`main.log` 当前 482 行，无 privacy-guard/timezone 错误，`proxy_setting: 'none'` 仍生效，无真实主机名命中。
  - 缓存与缓存名核对：`Claude-3p` 的 Cache / Code Cache / GPUCache / Session Storage / sentry / logs 已被 Claude 重新创建为空的新缓存（新 `sentry/scope_v3.json` 不含真实主机名 / `DESKTOP-8H2K4Q1`，队列 `[]`）；`Claude-Data` 配置目录缓存保持已清理状态；`Claude-3p/claude_desktop_config.json` 的 `remoteToolsDeviceName` 已由 Claude 按伪装后的 `os.hostname()` 重新生成为 `desktop-8h2k4q1`（真实主机名不再出现），`Claude-Data` 中该键保持移除。
  - 启动拦截日志正常：注册表伪装（`readRegistryValues` #1–#3，`BuildLabEx`）、`os.cpus`（Generic x64 Processor）、`os.hostname`（DESKTOP-8H2K4Q1）、`readWindowsProxySetting`（no proxy detected）、event logging / RUM 拦截持续出现；3 个 session 均完成 preload 注册与渲染插件执行。
- 残留与说明（如实记录）：诊断探针、`process.getSystemVersion()` / `os.release()` / 内存 / GPU / `os.userInfo()` / `homedir()` / 网卡列表按此前用户决定与功能需要保持真实；`anthropic-client-os-platform` 仍为 `win32`（与伪装后的 Windows 10 版本一致）；非受信任页面/未附加 CDP 的 Worker 继承启动时的 `TZ` 环境（插件启动时已设为伪装时区，故不是真实时区，但不会随 GUI 切换实时变化）；受信任 Claude 页面的 Worker 由 CDP `Emulation.setTimezoneOverride` 原生覆盖；子帧在 `frame-created` 阶段注入（页面脚本前），导航后由 `did-frame-navigate` / `did-frame-finish-load` 补注入，极端情况下子帧导航内联脚本可能先于补注入读取一次真实时区（随后立即修正；主框架不受影响）。GUI 中切换时区立即生效于主进程、主框架、子帧、受信任页面 Worker 与后续出站请求头；再次重启后保持所选时区。

### 11.18 伪装时区切换为「太平洋时区 (US & Canada)」并核对（2026-12-29 晚，UTC 2026-12-30 06:33）

- 用户要求：将伪装时区改为「太平洋时区 US&Canada」（Windows 显示名 `(UTC-08:00) Pacific Time (US & Canada)`，IANA `America/Los_Angeles`）并核对是否生效。
- 变更：将 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/plugin-host.json` 中 `settings['privacy-guard'].timezone` 由 `UTC` 改为 `America/Los_Angeles`（其余设置保持不变：`enabled:true`、`observe:true`、`updater:false`、其余 9 个通道 `true`），随后通过计划任务重启 Claude Desktop（跳过缓存清理，`-SkipCleanup -ExpectedTimezone America/Los_Angeles`）。插件代码无需修改（GUI 下拉中的 `America/Los_Angeles` 即对应此项）。
- 核对结果（`restart-verify-result.json`：`startedAt 2026-12-29 22:33:27`，新进程 pid 22268，启动 22:33:38；`done:true`）：
  - `plugin-host.log`：`initialized: ... timezone=true env=true blocking=on tz=America/Los_Angeles`；`plugin privacy-guard: ... version=1.5.0 ... rpc=[..., setTimezone, ...]`；`ready: ... observe=on timezone=America/Los_Angeles hooks: ... timezone=true`；`loaded 3/3 plugin(s)`；无 `timezone CDP attach skipped`、无 privacy-guard 报错。
  - `plugin-host.json`：`timezone:"America/Los_Angeles"`，`settingsCheck:true`。
  - 主进程实证：清理前 `main.log` 以 UTC 记录（`2026-12-30 04:10:03 Starting app`），本次重启后的 `Starting app` 为 **`2026-12-29 22:33:38`**，与 UTC 06:33:38 相差 -8 小时（PST，UTC-8），与 Windows 真实时区（UTC-8）一致，证明主进程时区伪装已切换到 Pacific；`main.log` 新段 420 行无错误。
  - 子进程环境实证：重启后新启动的 shell/Node 进程继承 `TZ=America/Los_Angeles`（`Intl` 解析为 `America/Los_Angeles`、`getTimezoneOffset()=480`），说明 `process.env.TZ` 已正确传给 Claude Code 等子进程。
  - 请求头映射：`logic.deviceHeaderReplacement('anthropic-client-timezone', {timezone:'America/Los_Angeles'})` 返回 `America/Los_Angeles`；`isValidTimezone` 为 `true`，归一化保持该值。
  - Windows 实际时区未修改：`Get-TimeZone` 仍为系统真实时区（UTC-8），系统本地时间未改动。
  - 原有伪装继续生效：`readRegistryValues`（#1–#3，BuildLabEx）、`os.cpus`（Generic x64 Processor）、`os.hostname`（DESKTOP-8H2K4Q1）日志出现；新启动 `startup-perf` 记录 `proxy_setting: 'none'`；event logging / RUM 拦截持续；`remoteToolsDeviceName` 仍为 `desktop-8h2k4q1`，无真实主机名。
- 备注：本次 `restart-verify` 的 `proxySpoofLog` 字段为 false 仅因采样窗口内未打印 `blocked native READ claude-native/readWindowsProxySetting` 日志行（`proxy_setting: 'none'` 已在 `main.log` 新段确认）；`osInfoHook`/`deviceInfoChannel` 字段因本次未重置为新字段读取而为旧值，实际以 `plugin-host.log` 中 `initialized`/`ready` 的 `osInfo=true`、`deviceInfo` 为准。
- 当前状态：Claude Desktop 20.10192.0.0 运行中（pid 22268），Privacy Guard 1.5.0，伪装时区 `America/Los_Angeles`，下次启动/重启保持该值；如需切换其他时区，可在 Privacy Guard GUI「伪装时区」下拉直接选择并立即生效。

### 11.19 Privacy Guard 1.6.0：Claude Code CLI 遥测拦截（2026-12-30，UTC 10:02 重启核对）

- 用户要求：「Claude Code CLI 要不也一起拦截掉？」——把 Claude Desktop 启动的 Claude Code 进程也纳入 Privacy Guard。
- 结论与方案：Claude Code 是独立的 Bun 可执行文件（`claude.exe`），有自己的网络栈，Electron 的 fetch/request/webRequest 钩子覆盖不到；Claude Code 只通过环境变量读取关闭开关（`docs/claude-code-risk-control.md` §0.1、§5.5）。因此新增第 11 个通道 `claudeCode`（默认开启）：在 Claude Desktop 启动 Claude Code 的两条路径上强制注入关闭遥测的环境变量，而不是做 MITM 代理（Network Inspector 的代理方案只能改写部分字段、需要自签证书并把 TLS 指纹变成桌面主进程；环境开关从源头关闭上报通道）。
- 注入的 8 个开关（均为 `1`）：`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY`、`DO_NOT_TRACK`、`DISABLE_ERROR_REPORTING`、`DISABLE_GROWTHBOOK`、`DISABLE_AUTOUPDATER`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`、`DISABLE_FEEDBACK_COMMAND`。关闭：第一方事件日志（`api/event_logging/v2/batch`）、Datadog 事件与错误、用量指标（`api/claude_code/metrics`）、GrowthBook 功能开关（`/api/eval*`）、自动更新清单、会话分享、`/feedback`、bootstrap。
- `logic.cjs`：`CHANNELS` 增加 `claudeCode`；`isInitialized` 要求该键存在，1.5.x 旧设置首次启动补 `claudeCode:true`（保留 `updater:false`、时区等原选择）。
- `hooks.cjs`：新增 `CLI_ENV_KEYS`（8 个开关）、`isClaudeCodeCommand`（Windows `claude.exe` / 其他平台 `claude`，兼容 `disclaimer -- claude …` 启动器形式，排除 `process.execPath` 自身）、`claudeCodeEnv`（先去掉同名不同大小写的旧变量，再全部写 `1`，不修改调用方原对象）、`installClaudeCodeHook`（包装 `child_process.spawn` / `child_process.spawnSync`，以及 `MessageChannelMain` 端口原型的 `postMessage`——桌面端 `cli-spawn-host` 通过 `{type:"spawn", command, args, cwd, env}` 消息把启动参数发给辅助进程，钩子只改写这类消息的 `env`，其他消息和其他程序原样放行）；每次改写记录一条 `source: cli`、`method: SPAWN`、`url: cli://claude-code/env`、`channel: claudeCode` 的日志，内容为 8 个开关值；通道由开变关时记录一条 `method: OFF`、`blocked:false` 的日志并说明已运行的 Claude Code 需重启才恢复。`createEnvGuard(env, keys)` 改为按开关集合增量应用/恢复：`eventLogging` 管 `ENV_KEYS`（宿主进程环境原有 3 个），`claudeCode` 管 `CLI_ENV_KEYS`。
- `main.cjs`：`hookStatus.claudeCode`，安装钩子并在 `ready` 重试；`envGuard = createEnvGuard(process.env, [...ENV_KEYS, ...CLI_ENV_KEYS])`，`applyEnv()` 按 `enabled && channels.eventLogging` 与 `enabled && channels.claudeCode` 分别应用；`initialized` / `ready` 日志增加 `claudeCode=`。
- `renderer.js`：三语新增第 11 行「Claude Code CLI 遥测 / Claude Code CLI telemetry / Claude Code CLI 遙測」开关与说明、`Claude Code` 钩子徽标、概览卡片、日志筛选与来源标签 `Claude Code spawn`、页脚范围说明；`plugin.json` 升至 `1.6.0`；插件 README 与根 README（中英）同步。
- 不改的部分：模型请求本身及其携带的 `metadata.user_id`（`device_id`/`account_uuid`/`session_id`）、工作目录、git 状态、账号邮箱等 Claude Code 无法关闭；终端里直接运行的 `claude` 不是 Claude Desktop 的子进程，不在本通道范围。

**验证**：

- 单元测试 `tests/privacy-guard.test.cjs`：38/38 通过（新增 5 项：默认设置含 `claudeCode` 与 1.5.x 迁移；`createEnvGuard` 按集合应用/恢复；命令识别（`claude.exe`、启动器形式、排除桌面主程序自身、大小写变体）与 `claudeCodeEnv`；主进程 `spawn`/`spawnSync` 注入与日志；`cli-spawn-host` 消息注入、其他消息/程序放行、重复安装不重复包装；通道关闭时不改写并记录 `OFF`）。
- 真实 Electron 41.2.1 集成测试 `lab/privacy-guard-electron-test/main.js`：63/63 通过（新增 6 项：默认宿主环境 8 个开关齐全；真实 `MessageChannelMain` 传递的 spawn 消息 `env` 被改写且原消息不变；真实 `child_process.spawn` 调用被记录；关闭通道后宿主环境恢复、消息不改写、记录 `OFF`；重新开启恢复）。
- 渲染测试 `renderer-app/main.js`：32/32 通过（13 个开关、`Claude Code` 钩子徽标、日志行展开显示 `Claude Code spawn · 本机原生调用`、`已拦截 · Claude Code CLI` 与注入内容、筛选计数 7/2、英文页 9 行）。
- 安装器重建：`lab/build/LiteLoaderCC-Installer/liteloadercc-installer.exe`，10,721,792 字节，SHA-256 `18b6363ee24ce909f652fcf0eb76bf35af46125f61362b73910630920d6525c0`（旧 1.5.0 版备份为 `liteloadercc-installer.1.5.0.bak.exe`）；内嵌 `"version": "1.6.0"`（1）、`CLI_ENV_KEYS`（9）、`claudeCode`（45）、`Claude Code spawn`（6）、`cli://claude-code/env`（3）。便携目录 `lab/build/LiteLoaderCC-Installer/LiteLoaderCC/plugins/privacy-guard/` 9 个文件与仓库逐字节一致。
- 真实 Claude Desktop 重启核对（`restart-verify-result.json`，`startedAt 2026-12-30 02:02:24` 本地 = 10:02:24 UTC；新进程 pid 25556，启动 02:02:41 本地）：
  - `plugin-host.log`：`initialized: ... timezone=true env=true claudeCode=true blocking=on tz=America/Los_Angeles`；`plugin privacy-guard: ... version=1.6.0 ... rpc=[getState, setEnabled, setChannel, setObserve, blockAllNow, setTimezone, clearLog]`；`ready: blocking=on channels=eventLogging,rum,crash,favicons,dictation,otlp,systemProxy,analytics,deviceInfo,claudeCode observe=on timezone=America/Los_Angeles hooks: ... osInfo=true timezone=true env=true claudeCode=true`；`loaded 3/3 plugin(s)`。
  - `plugin-host.json`：`{"enabled":true,"observe":true,"channels":{...,"updater":false,...,"claudeCode":true},"timezone":"America/Los_Angeles"}`（旧设置补 `claudeCode:true`，保留 `updater:false` 与所选时区；`settingsCheck:true`）。
  - 新启动的 Claude Code 进程（pid 23184 / 22896 / 11444，启动时间 02:03:01 / 02:03:03 / 02:03:05）对应 `plugin-host.log` 中 `blocked cli SPAWN claude-code/env [claudeCode] (#1–#3)`（10:03:01 / 10:03:03 / 10:03:05 UTC）。
  - 重启后新开的 Claude Code 会话环境实证（本会话进程）：`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`、`DISABLE_TELEMETRY=1`、`DO_NOT_TRACK=1`、`DISABLE_ERROR_REPORTING=1`、`DISABLE_GROWTHBOOK=1`、`DISABLE_AUTOUPDATER=1`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1`、`DISABLE_FEEDBACK_COMMAND=1`（其中 `DO_NOT_TRACK`、`DISABLE_GROWTHBOOK`、`DISABLE_AUTOUPDATER`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`、`DISABLE_FEEDBACK_COMMAND` 为此前 1.5.0 未注入的开关）。
  - 原有拦截继续生效：`readRegistryValues`（#1–#3）、`os.cpus`、`os.hostname`、`readWindowsProxySetting`、event logging / RUM 拦截日志照常出现；`main.log` 新段 `Starting app` 为 `2026-12-30 02:02:41`（PST，伪装时区），`[startup-perf]` 记录 `proxy_setting: 'none'`；`cli-diagnostics.jsonl` 最近 300 KB 中无 `event_logging` / `datadoghq` / `growthbook` / `api/claude_code/metrics` / `api/eval` / `bootstrap` / `trusted_devices` / `oauth/usage` 等命中（重启后 506 条诊断事件均为本地 git/设置/输入解析类）。
  - 备注：`restart-verify-result.json` 的 `mainLogErrors` 两条 updater 错误（2026-12-29 23:33 / 23:34）是 `main.log` 历史行（脚本按行号切片的既有行为），不是本次重启产生的；首次重启核对时脚本用 `ReadAllLines` 读取被 Claude 占用的日志失败而误报 `version: 1.0.0`，已改为 `FileShare.ReadWrite` 读取并改用 `[regex]::Match` 取值后重跑，本次结果为 `version: 1.6.0`、`claudeCodeHook: true`。
- 当前状态：Claude Desktop 20.10192.0.0 运行中（pid 25556），Privacy Guard 1.6.0，11 个通道全部开启（`updater:false` 为用户既有选择），伪装时区 `America/Los_Angeles`。
