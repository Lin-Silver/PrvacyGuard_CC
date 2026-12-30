// Settings page for privacy-guard: permanent telemetry switches, hook status
// and a live view of the traffic Claude Desktop sends to Claude/Anthropic.
// Runs in the preload's isolated world; all work happens in main.cjs via RPC.
(() => {
  'use strict';

  const PLUGIN_ID = 'privacy-guard';
  const REFRESH_TIME = 2000;
  const CHANNEL_ROWS = [
    ['eventLogging', 'channelEventLogging', 'channelEventLoggingHint', 'filterEventLogging', 'statEventLogging', 'Event Logging'],
    ['rum', 'channelRum', 'channelRumHint', 'filterRum', 'statRum', 'Datadog RUM'],
    ['crash', 'channelCrash', 'channelCrashHint', 'filterCrash', 'statCrash', 'Crash reports'],
    ['updater', 'channelUpdater', 'channelUpdaterHint', 'filterUpdater', 'statUpdater', 'Updater'],
    ['favicons', 'channelFavicons', 'channelFaviconsHint', 'filterFavicons', 'statFavicons', 'Google favicons'],
    ['dictation', 'channelDictation', 'channelDictationHint', 'filterDictation', 'statDictation', 'Dictation'],
    ['otlp', 'channelOtlp', 'channelOtlpHint', 'filterOtlp', 'statOtlp', 'OTLP export'],
    ['systemProxy', 'channelSystemProxy', 'channelSystemProxyHint', 'filterSystemProxy', 'statSystemProxy', 'System proxy'],
    ['analytics', 'channelAnalytics', 'channelAnalyticsHint', 'filterAnalytics', 'statAnalytics', 'Web analytics'],
    ['deviceInfo', 'channelDeviceInfo', 'channelDeviceInfoHint', 'filterDeviceInfo', 'statDeviceInfo', 'Device info'],
    ['claudeCode', 'channelClaudeCode', 'channelClaudeCodeHint', 'filterClaudeCode', 'statClaudeCode', 'Claude Code CLI'],
  ];
  const CHANNEL_KEYS = CHANNEL_ROWS.map((row) => row[0]);

  const TEXT = {
    en: {
      title: 'Privacy Guard',
      subtitle: 'Blocks Claude Desktop\u2019s telemetry channels and shows the data the app sends to Claude and Anthropic.',
      statusAllBlocked: 'All telemetry channels blocked',
      statusPartial: 'Telemetry blocking is partial',
      statusOff: 'Telemetry blocking is off',
      statusSaved: 'Saved permanently in {file}',
      blockCardTitle: 'One-click permanent block',
      blockCardHint: 'Turns on the master switch and every channel and writes them to plugin-host.json. The setting is applied again on every start and survives restarts and updates.',
      blockAllNow: 'Block all telemetry permanently',
      blockedDone: 'All telemetry channels blocked and saved',
      hooksTitle: 'Hooks',
      hookFetch: 'net.fetch',
      hookNodeFetch: 'global fetch',
      hookRequest: 'net.request',
      hookWebSocket: 'net.WebSocket',
      hookWebRequest: 'webRequest',
      hookCrash: 'crashReporter',
      hookNativeProxy: 'claude-native',
      hookOsInfo: 'node os',
      hookTimezone: 'timezone',
      hookEnv: 'env',
      hookClaudeCode: 'claude code',
      hookOn: 'installed',
      hookOff: 'missing',
      settingsTitle: 'Blocking',
      masterTitle: 'Block telemetry (master switch)',
      masterHint: 'Off lets every telemetry request through again. Recording can stay on.',
      observeTitle: 'Record Claude / Anthropic traffic',
      observeHint: 'Keeps the newest {n} requests in memory only; bodies are capped and credentials are masked.',
      channelsTitle: 'Outbound channels',
      channelEventLogging: 'Event logging',
      channelEventLoggingHint: 'POST /api/event_logging/* from the renderer and main process, plus Claude Code telemetry environment switches for child processes',
      channelRum: 'Datadog RUM',
      channelRumHint: 'POST /api/v2/rum and the browser-intake-*.datadoghq.* / ddog-gov.com collectors',
      channelCrash: 'Crash & error reports',
      channelCrashHint: 'Sentry envelopes to /api/landfill/* and native crash uploads through crashReporter.start',
      channelUpdater: 'Auto-update checks',
      channelUpdaterHint: 'Update feed requests to */api/desktop/*/*/update (carries device_id, app version and OS version) and releases.claude.com update sources; core downloads from downloads.claude.ai are not blocked. While the Device info channel is on, allowed update checks replace device_id with the stable fake UUID and report os_version 10.0.19045',
      channelFavicons: 'Connector favicons (Google)',
      channelFaviconsHint: 'Sends connector domains to www.google.com/s2/favicons and *.gstatic.com/faviconV2',
      channelDictation: 'Dictation / speech-to-text',
      channelDictationHint: 'WebSocket audio stream /api/ws/speech_to_text/voice_stream and the /v1/desktop/dictation/ticket handshake',
      channelOtlp: 'OTLP event export',
      channelOtlpHint: 'POST /v1/desktop/otlp/* used when an organization policy turns on desktop OTLP audit export',
      channelSystemProxy: 'Windows system proxy probe',
      channelSystemProxyHint: 'Stops Claude\u2019s claude-native addon from reading the Windows proxy configuration (WinHTTP/WinINet: auto-detect, PAC script, fixed proxy). When blocked it returns \u201cno proxy detected\u201d (autoDetect=false, pacAddress=false, fixed=false), so the desktop_app_startup_perf event records proxy_setting \u201cnone\u201d; the returned value is shown in the log details below. The startup proxy lookup fields (proxy_direct, proxy_answered_ms, proxy_lookup_outcome) are only sent inside that same event and stay blocked by the Event logging channel',
      channelAnalytics: 'Web UI product analytics',
      channelAnalyticsHint: 'Product-usage events sent by Claude\u2019s web UI and frame runtime: /api/mojito/v1, /api/organizations/*/experiences/track, /api/frame/track, /api/frame/telemetry, ClientMetricsService/ReportMetrics (site loads, captcha outcomes) and /v1/desktop/diagnostic_counts. Also covers OTLP collector paths /v1/logs, /v1/traces and /v1/metrics under the OTLP channel',
      channelDeviceInfo: 'Local device info spoofing',
      channelDeviceInfoHint: 'Answers reads of machine/OS identifiers with generic values: registry MachineGuid (stable fake GUID derived from ant-did) and Windows version values (BuildLabEx, UBR, EditionID, CurrentBuild, DisplayVersion, ProductName), os.cpus() model (Generic x64 Processor) and os.hostname() (DESKTOP-8H2K4Q1). On allowed Claude requests it also replaces anthropic-client-total-memory-gb (8), anthropic-client-device-class (8), anthropic-client-os-version (10.0.19045), anthropic-client-timezone (selected spoofed zone) and anthropic-device-id (stable fake UUID), and replaces device_id with the same fake UUID and os_version on allowed update checks',
      channelClaudeCode: 'Claude Code CLI telemetry',
      channelClaudeCodeHint: 'For every Claude Code process Claude Desktop starts (main-process child_process.spawn and the cli-spawn-host helper), forces the CLI telemetry switches on the spawn environment: CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, DISABLE_TELEMETRY, DO_NOT_TRACK, DISABLE_ERROR_REPORTING, DISABLE_GROWTHBOOK, DISABLE_AUTOUPDATER, CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY and DISABLE_FEEDBACK_COMMAND = 1, and sets them in the host process environment as well. Turns off Claude Code event logging, Datadog events and errors, metrics, GrowthBook feature flags, auto-update, session sharing, /feedback and bootstrap. Model requests and what they carry (device_id, session_id, cwd, git status) are not changed. Claude Code started from a terminal is not covered',
      timezoneTitle: 'Spoofed time zone',
      timezoneHint: 'Claude Desktop sees this time zone in its main process (Intl, Date, child-process TZ), renderer pages and workers, and anthropic-client-timezone headers. Windows\u2019 real time zone is not changed. Controlled by the Device info channel; turning that channel off restores the real time zone.',
      timezoneSaved: 'Spoofed time zone updated',
      statsTitle: 'Overview',
      statBlocked: 'Blocked',
      statAllowed: 'Allowed (recorded)',
      statEventLogging: 'Event logging blocked',
      statRum: 'Datadog RUM blocked',
      statCrash: 'Crash reports blocked',
      statUpdater: 'Auto-update blocked',
      statFavicons: 'Favicons blocked',
      statDictation: 'Dictation blocked',
      statOtlp: 'OTLP export blocked',
      statSystemProxy: 'System proxy probes blocked',
      statAnalytics: 'Web analytics blocked',
      statDeviceInfo: 'Device info reads spoofed',
      statClaudeCode: 'Claude Code spawns patched',
      statRecorded: '{n} recorded since start',
      logTitle: 'Traffic to Claude / Anthropic',
      logHint: 'Newest first. Click a row to see headers and the request body.',
      filterAll: 'All',
      filterBlocked: 'Blocked',
      filterAllowed: 'Allowed',
      filterEventLogging: 'Event logging',
      filterRum: 'Datadog RUM',
      filterCrash: 'Crash reports',
      filterUpdater: 'Auto-update',
      filterFavicons: 'Favicons',
      filterDictation: 'Dictation',
      filterOtlp: 'OTLP export',
      filterSystemProxy: 'System proxy',
      filterAnalytics: 'Web analytics',
      filterDeviceInfo: 'Device info',
      filterClaudeCode: 'Claude Code CLI',
      clearLog: 'Clear log',
      cleared: 'Log cleared',
      logEmpty: 'No matching traffic recorded yet.',
      blockedTag: 'BLOCKED',
      allowedTag: 'ALLOWED',
      detailUrl: 'URL',
      detailSource: 'Source',
      detailStatus: 'Status',
      detailRequestSize: 'Request body',
      detailResponseSize: 'Response length',
      detailError: 'Error',
      detailNote: 'Note',
      detailHeaders: 'Headers',
      detailBody: 'Request body',
      detailNoBody: 'No request body captured',
      detailReturned: 'Returned value',
      detailNoReturned: 'No value returned',
      nativeProxyNote: 'Returned to Claude: no proxy detected (autoDetect=false, pacAddress=false, fixed=false \u2192 proxy_setting \u201cnone\u201d). The Windows proxy configuration was not read.',
      kindClaude: 'Claude / Anthropic host',
      kindTelemetry: 'Telemetry collector',
      kindLocal: 'Local native call',
      footerScope: 'Scope: requests sent to Anthropic domains (claude.ai, claude.com, anthropic.com, claudeusercontent.com), the third-party collectors above (Datadog, Sentry, Google favicons), the update, dictation and OTLP endpoints, local claude-native / node:os calls (Windows proxy probe, registry and CPU/hostname reads), and Claude Code processes spawned by Claude Desktop (telemetry-off environment injected). Other hosts and the local inference gateway (127.0.0.1) are not recorded unless the URL carries one of these endpoints. The log is memory-only and clears on restart.',
      loading: 'Loading\u2026',
      errorPrefix: 'privacy-guard: ',
    },
    'zh-CN': {
      title: '隐私守卫',
      subtitle: '拦截 Claude Desktop 的遥测通道，并展示应用发往 Claude / Anthropic 的网络数据。',
      statusAllBlocked: '全部遥测通道已拦截',
      statusPartial: '仅部分遥测通道被拦截',
      statusOff: '遥测拦截已关闭',
      statusSaved: '已永久保存到 {file}',
      blockCardTitle: '一键永久拦截',
      blockCardHint: '打开总开关与全部通道，并写入 plugin-host.json；每次启动都会重新生效，重启与更新后仍保留。',
      blockAllNow: '一键永久拦截全部遥测',
      blockedDone: '已拦截全部遥测通道并永久保存',
      hooksTitle: '挂载状态',
      hookFetch: 'net.fetch',
      hookNodeFetch: 'global fetch',
      hookRequest: 'net.request',
      hookWebSocket: 'net.WebSocket',
      hookWebRequest: 'webRequest',
      hookCrash: 'crashReporter',
      hookNativeProxy: 'claude-native',
      hookOsInfo: 'node os',
      hookTimezone: '时区',
      hookEnv: 'env',
      hookClaudeCode: 'Claude Code',
      hookOn: '已安装',
      hookOff: '未安装',
      settingsTitle: '拦截设置',
      masterTitle: '拦截遥测（总开关）',
      masterHint: '关闭后所有遥测请求会恢复放行，记录可以继续保留。',
      observeTitle: '记录发往 Claude / Anthropic 的网络数据',
      observeHint: '仅在内存中保留最近 {n} 条请求；请求体会截断，凭据会打码。',
      channelsTitle: '外发通道',
      channelEventLogging: '事件日志 (Event Logging)',
      channelEventLoggingHint: '渲染进程与主进程的 POST /api/event_logging/*，并为子进程设置 Claude Code 遥测环境变量',
      channelRum: 'Datadog RUM',
      channelRumHint: 'POST /api/v2/rum 以及 browser-intake-*.datadoghq.* / ddog-gov.com 采集域名',
      channelCrash: '崩溃与错误上报',
      channelCrashHint: '发往 /api/landfill/* 的 Sentry 信封，以及 crashReporter.start 的原生崩溃上传',
      channelUpdater: '自动更新检查 (Updater)',
      channelUpdaterHint: '发往 */api/desktop/*/*/update（携带 device_id、版本、系统版本）与 releases.claude.com 的更新源请求；downloads.claude.ai 的核心下载不会被拦截。开启「本机信息伪装」后，放行的更新检查会把 device_id 替换为同一个固定假 UUID，并把 os_version 替换为 10.0.19045',
      channelFavicons: '连接器图标 (Google Favicons)',
      channelFaviconsHint: '把连接器域名发给 www.google.com/s2/favicons 与 *.gstatic.com/faviconV2',
      channelDictation: '听写 / 语音转写 (Dictation)',
      channelDictationHint: 'wss://…/api/ws/speech_to_text/voice_stream 音频流，以及 /v1/desktop/dictation/ticket 票据请求',
      channelOtlp: 'OTLP 事件导出',
      channelOtlpHint: '组织策略开启桌面端 OTLP 审计导出时使用的 POST /v1/desktop/otlp/*',
      channelSystemProxy: 'Windows 系统代理探测',
      channelSystemProxyHint: '阻止 Claude 的 claude-native 原生模块读取 Windows 系统代理配置（WinHTTP/WinINet：自动检测、PAC 脚本、固定代理）。被拦截时返回「未检测到任何代理」（autoDetect=false, pacAddress=false, fixed=false），desktop_app_startup_perf 事件中的 proxy_setting 记为 none；返回值在下方日志详情中查看。启动时的代理探测字段（proxy_direct、proxy_answered_ms、proxy_lookup_outcome）只随同一事件发送，仍由「事件日志」通道拦截。不会影响系统代理本身的路由与 Claude Code 子进程的代理环境变量',
      channelAnalytics: '网页界面产品分析',
      channelAnalyticsHint: 'Claude 网页界面与 frame 运行时发送的产品使用统计：/api/mojito/v1、/api/organizations/*/experiences/track、/api/frame/track、/api/frame/telemetry、ClientMetricsService/ReportMetrics（访问的站点、验证码结果）与 /v1/desktop/diagnostic_counts。OTLP 通道同时覆盖自定义采集器的 /v1/logs、/v1/traces、/v1/metrics 路径',
      channelDeviceInfo: '本机信息伪装',
      channelDeviceInfoHint: '读取本机/系统标识时返回通用值：注册表 MachineGuid（由 ant-did 派生的固定假 GUID）与 Windows 版本字段（BuildLabEx、UBR、EditionID、CurrentBuild、DisplayVersion、ProductName），os.cpus() 型号（Generic x64 Processor）与 os.hostname()（DESKTOP-8H2K4Q1）。对放行的 Claude 请求还会把 anthropic-client-total-memory-gb（8）、anthropic-client-device-class（8）、anthropic-client-os-version（10.0.19045）、anthropic-client-timezone（所选伪装时区）与 anthropic-device-id（固定假 UUID）替换为通用值，并在放行的更新检查中把 device_id 替换为同一个固定假 UUID、替换 os_version',
      channelClaudeCode: 'Claude Code CLI 遥测',
      channelClaudeCodeHint: '对 Claude Desktop 启动的每个 Claude Code 进程（主进程 child_process.spawn 与 cli-spawn-host 辅助进程），在启动环境里强制写入关闭遥测的开关：CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC、DISABLE_TELEMETRY、DO_NOT_TRACK、DISABLE_ERROR_REPORTING、DISABLE_GROWTHBOOK、DISABLE_AUTOUPDATER、CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY 与 DISABLE_FEEDBACK_COMMAND 均为 1，并同时写入宿主进程环境。关闭 Claude Code 的事件日志、Datadog 事件与错误、用量指标、GrowthBook 功能开关、自动更新、会话分享、/feedback 与 bootstrap。模型请求本身及其携带的 device_id、session_id、工作目录、git 状态不会改变；在终端里直接运行的 Claude Code 不受此通道影响',
      timezoneTitle: '伪装时区',
      timezoneHint: 'Claude Desktop 的主进程（Intl、Date、子进程 TZ）、渲染页面与 Worker 以及 anthropic-client-timezone 请求头都会看到这里选择的时区，不会修改 Windows 的实际时区。由「本机信息伪装」通道控制；关闭该通道会恢复真实时区。',
      timezoneSaved: '伪装时区已更新',
      statsTitle: '概览',
      statBlocked: '已拦截',
      statAllowed: '已放行（已记录）',
      statEventLogging: '事件日志拦截',
      statRum: 'RUM 拦截',
      statCrash: '崩溃上报拦截',
      statUpdater: '自动更新拦截',
      statFavicons: '连接器图标拦截',
      statDictation: '听写拦截',
      statOtlp: 'OTLP 导出拦截',
      statSystemProxy: '系统代理探测拦截',
      statAnalytics: '网页分析拦截',
      statDeviceInfo: '本机信息伪装次数',
      statClaudeCode: 'Claude Code 启动环境改写',
      statRecorded: '启动以来共记录 {n} 条',
      logTitle: '发往 Claude / Anthropic 的网络数据',
      logHint: '最新在前；点击一行查看请求头与请求体。',
      filterAll: '全部',
      filterBlocked: '已拦截',
      filterAllowed: '已放行',
      filterEventLogging: '事件日志',
      filterRum: 'Datadog RUM',
      filterCrash: '崩溃上报',
      filterUpdater: '自动更新',
      filterFavicons: '连接器图标',
      filterDictation: '听写',
      filterOtlp: 'OTLP 导出',
      filterSystemProxy: '系统代理',
      filterAnalytics: '网页分析',
      filterDeviceInfo: '本机信息伪装',
      filterClaudeCode: 'Claude Code CLI',
      clearLog: '清空日志',
      cleared: '日志已清空',
      logEmpty: '暂无匹配的记录。',
      blockedTag: '已拦截',
      allowedTag: '放行',
      detailUrl: 'URL',
      detailSource: '来源',
      detailStatus: '状态',
      detailRequestSize: '请求体',
      detailResponseSize: '响应长度',
      detailError: '错误',
      detailNote: '说明',
      detailHeaders: '请求头',
      detailBody: '请求体',
      detailNoBody: '未捕获请求体',
      detailReturned: '返回值',
      detailNoReturned: '未返回值',
      nativeProxyNote: '已向 Claude 返回「未检测到任何代理」（autoDetect=false, pacAddress=false, fixed=false → proxy_setting 记为 none）。未读取 Windows 代理配置。',
      kindClaude: 'Claude / Anthropic 域名',
      kindTelemetry: '遥测采集域名',
      kindLocal: '本机原生调用',
      footerScope: '范围：发往 Anthropic 域名（claude.ai、claude.com、anthropic.com、claudeusercontent.com）、上述第三方采集域名（Datadog、Sentry、Google favicon）、更新、听写与 OTLP 端点，本机 claude-native / node:os 调用（Windows 系统代理探测、注册表与 CPU/主机名读取），以及 Claude Desktop 启动 Claude Code 进程时的环境改写。其他主机与本地推理网关 (127.0.0.1) 不记录，除非其地址携带上述端点。日志仅保存在内存，重启即清空。',
      loading: '加载中…',
      errorPrefix: 'privacy-guard: ',
    },
    'zh-TW': {
      title: '隱私守衛',
      subtitle: '攔截 Claude Desktop 的遙測通道，並顯示應用程式送往 Claude / Anthropic 的網路資料。',
      statusAllBlocked: '全部遙測通道已攔截',
      statusPartial: '僅部分遙測通道被攔截',
      statusOff: '遙測攔截已關閉',
      statusSaved: '已永久儲存到 {file}',
      blockCardTitle: '一鍵永久攔截',
      blockCardHint: '開啟總開關與全部通道，並寫入 plugin-host.json；每次啟動都會重新生效，重新啟動與更新後仍保留。',
      blockAllNow: '一鍵永久攔截全部遙測',
      blockedDone: '已攔截全部遙測通道並永久儲存',
      hooksTitle: '掛載狀態',
      hookFetch: 'net.fetch',
      hookNodeFetch: 'global fetch',
      hookRequest: 'net.request',
      hookWebSocket: 'net.WebSocket',
      hookWebRequest: 'webRequest',
      hookCrash: 'crashReporter',
      hookNativeProxy: 'claude-native',
      hookOsInfo: 'node os',
      hookTimezone: '時區',
      hookEnv: 'env',
      hookClaudeCode: 'Claude Code',
      hookOn: '已安裝',
      hookOff: '未安裝',
      settingsTitle: '攔截設定',
      masterTitle: '攔截遙測（總開關）',
      masterHint: '關閉後所有遙測請求會恢復放行，記錄可以繼續保留。',
      observeTitle: '記錄送往 Claude / Anthropic 的網路資料',
      observeHint: '僅在記憶體中保留最近 {n} 筆請求；請求主體會截斷，憑證會遮罩。',
      channelsTitle: '外送通道',
      channelEventLogging: '事件記錄 (Event Logging)',
      channelEventLoggingHint: '渲染程序與主程序的 POST /api/event_logging/*，並為子程序設定 Claude Code 遙測環境變數',
      channelRum: 'Datadog RUM',
      channelRumHint: 'POST /api/v2/rum 以及 browser-intake-*.datadoghq.* / ddog-gov.com 收集網域',
      channelCrash: '當機與錯誤回報',
      channelCrashHint: '送往 /api/landfill/* 的 Sentry 信封，以及 crashReporter.start 的原生當機上傳',
      channelUpdater: '自動更新檢查 (Updater)',
      channelUpdaterHint: '送往 */api/desktop/*/*/update（攜帶 device_id、版本、系統版本）與 releases.claude.com 的更新來源請求；downloads.claude.ai 的核心下載不會被攔截。開啟「本機資訊偽裝」後，放行的更新檢查會將 device_id 替換為同一個固定假 UUID，並將 os_version 替換為 10.0.19045',
      channelFavicons: '連接器圖示 (Google Favicons)',
      channelFaviconsHint: '將連接器網域送往 www.google.com/s2/favicons 與 *.gstatic.com/faviconV2',
      channelDictation: '聽寫 / 語音轉寫 (Dictation)',
      channelDictationHint: 'wss://…/api/ws/speech_to_text/voice_stream 音訊串流，以及 /v1/desktop/dictation/ticket 票據請求',
      channelOtlp: 'OTLP 事件匯出',
      channelOtlpHint: '組織原則開啟桌面端 OTLP 稽核匯出時使用的 POST /v1/desktop/otlp/*',
      channelSystemProxy: 'Windows 系統代理探測',
      channelSystemProxyHint: '阻止 Claude 的 claude-native 原生模組讀取 Windows 系統代理設定（WinHTTP/WinINet：自動偵測、PAC 指令碼、固定代理）。被攔截時回傳「未偵測到任何代理」（autoDetect=false, pacAddress=false, fixed=false），desktop_app_startup_perf 事件中的 proxy_setting 記為 none；回傳值可在下方記錄詳情中查看。啟動時的代理探測欄位（proxy_direct、proxy_answered_ms、proxy_lookup_outcome）只隨同一事件傳送，仍由「事件記錄」通道攔截。不會影響系統代理本身的路由與 Claude Code 子程序的代理環境變數',
      channelAnalytics: '網頁介面產品分析',
      channelAnalyticsHint: 'Claude 網頁介面與 frame 執行環境傳送的產品使用統計：/api/mojito/v1、/api/organizations/*/experiences/track、/api/frame/track、/api/frame/telemetry、ClientMetricsService/ReportMetrics（造訪的網站、驗證碼結果）與 /v1/desktop/diagnostic_counts。OTLP 通道同時涵蓋自訂收集器的 /v1/logs、/v1/traces、/v1/metrics 路徑',
      channelDeviceInfo: '本機資訊偽裝',
      channelDeviceInfoHint: '讀取本機/系統識別碼時回傳通用值：登錄檔 MachineGuid（由 ant-did 衍生的固定假 GUID）與 Windows 版本欄位（BuildLabEx、UBR、EditionID、CurrentBuild、DisplayVersion、ProductName），os.cpus() 型號（Generic x64 Processor）與 os.hostname()（DESKTOP-8H2K4Q1）。對放行的 Claude 請求還會將 anthropic-client-total-memory-gb（8）、anthropic-client-device-class（8）、anthropic-client-os-version（10.0.19045）、anthropic-client-timezone（所選偽裝時區）與 anthropic-device-id（固定假 UUID）替換為通用值，並在放行的更新檢查中將 device_id 替換為同一個固定假 UUID、替換 os_version',
      channelClaudeCode: 'Claude Code CLI 遙測',
      channelClaudeCodeHint: '對 Claude Desktop 啟動的每個 Claude Code 程序（主程序 child_process.spawn 與 cli-spawn-host 輔助程序），在啟動環境中強制寫入關閉遙測的開關：CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC、DISABLE_TELEMETRY、DO_NOT_TRACK、DISABLE_ERROR_REPORTING、DISABLE_GROWTHBOOK、DISABLE_AUTOUPDATER、CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY 與 DISABLE_FEEDBACK_COMMAND 均為 1，並同時寫入宿主程序環境。關閉 Claude Code 的事件記錄、Datadog 事件與錯誤、用量指標、GrowthBook 功能開關、自動更新、會話分享、/feedback 與 bootstrap。模型請求本身及其攜帶的 device_id、session_id、工作目錄、git 狀態不會改變；在終端機直接執行的 Claude Code 不受此通道影響',
      timezoneTitle: '偽裝時區',
      timezoneHint: 'Claude Desktop 的主程序（Intl、Date、子程序 TZ）、渲染頁面與 Worker 以及 anthropic-client-timezone 請求標頭都會看到這裡選擇的時區，不會修改 Windows 的實際時區。由「本機資訊偽裝」通道控制；關閉該通道會恢復真實時區。',
      timezoneSaved: '偽裝時區已更新',
      statsTitle: '概覽',
      statBlocked: '已攔截',
      statAllowed: '已放行（已記錄）',
      statEventLogging: '事件記錄攔截',
      statRum: 'RUM 攔截',
      statCrash: '當機回報攔截',
      statUpdater: '自動更新攔截',
      statFavicons: '連接器圖示攔截',
      statDictation: '聽寫攔截',
      statOtlp: 'OTLP 匯出攔截',
      statSystemProxy: '系統代理探測攔截',
      statAnalytics: '網頁分析攔截',
      statDeviceInfo: '本機資訊偽裝次數',
      statClaudeCode: 'Claude Code 啟動環境改寫',
      statRecorded: '啟動以來共記錄 {n} 筆',
      logTitle: '送往 Claude / Anthropic 的網路資料',
      logHint: '最新在前；點擊一列查看請求標頭與請求主體。',
      filterAll: '全部',
      filterBlocked: '已攔截',
      filterAllowed: '已放行',
      filterEventLogging: '事件記錄',
      filterRum: 'Datadog RUM',
      filterCrash: '當機回報',
      filterUpdater: '自動更新',
      filterFavicons: '連接器圖示',
      filterDictation: '聽寫',
      filterOtlp: 'OTLP 匯出',
      filterSystemProxy: '系統代理',
      filterAnalytics: '網頁分析',
      filterDeviceInfo: '本機資訊偽裝',
      filterClaudeCode: 'Claude Code CLI',
      clearLog: '清除記錄',
      cleared: '記錄已清除',
      logEmpty: '尚無符合的記錄。',
      blockedTag: '已攔截',
      allowedTag: '放行',
      detailUrl: 'URL',
      detailSource: '來源',
      detailStatus: '狀態',
      detailRequestSize: '請求主體',
      detailResponseSize: '回應長度',
      detailError: '錯誤',
      detailNote: '說明',
      detailHeaders: '請求標頭',
      detailBody: '請求主體',
      detailNoBody: '未擷取請求主體',
      detailReturned: '回傳值',
      detailNoReturned: '未回傳值',
      nativeProxyNote: '已向 Claude 回傳「未偵測到任何代理」（autoDetect=false, pacAddress=false, fixed=false → proxy_setting 記為 none）。未讀取 Windows 代理設定。',
      kindClaude: 'Claude / Anthropic 網域',
      kindTelemetry: '遙測收集網域',
      kindLocal: '本機原生呼叫',
      footerScope: '範圍：送往 Anthropic 網域（claude.ai、claude.com、anthropic.com、claudeusercontent.com）、上述第三方收集網域（Datadog、Sentry、Google favicon）、更新、聽寫與 OTLP 端點，本機 claude-native / node:os 呼叫（Windows 系統代理探測、登錄檔與 CPU/主機名稱讀取），以及 Claude Desktop 啟動 Claude Code 程序時的環境改寫。其他主機與本機推論閘道 (127.0.0.1) 不記錄，除非其位址攜帶上述端點。記錄僅保存在記憶體，重新啟動即清除。',
      loading: '載入中…',
      errorPrefix: 'privacy-guard: ',
    },
  };

  const LOG_STYLE = [
    '.pg-log summary::-webkit-details-marker{display:none}',
    '.pg-log summary{list-style:none}',
    '.pg-log summary:hover{background:rgba(127,127,127,.07)}',
    '.pg-log details[open]>summary{background:rgba(127,127,127,.06)}',
    '.pg-log .pg-chevron{display:inline-block;flex:none;width:12px;transition:transform .12s}',
    '.pg-log details[open]>summary .pg-chevron{transform:rotate(90deg)}',
    '.pg-log pre{margin:0;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;max-height:260px;overflow:auto;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,.10);user-select:text}',
    '.pg-log code{overflow-wrap:anywhere;word-break:break-all;user-select:text}',
  ].join('');

  const HTML = (tag, attrs, ...children) => {
    const node = document.createElement(tag);
    if (attrs) for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'style') node.style.cssText = value;
      else if (key === 'text') node.textContent = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) if (child !== null && child !== undefined) {
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  };

  const fmt = (template, vars) => template.replace(/\{(\w+)\}/g, (_, key) => (vars[key] === undefined ? '' : String(vars[key])));

  const formatBytes = (bytes) => {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(n % 1024 === 0 ? 0 : 1) + ' KB';
    return (n / 1024 / 1024).toFixed(1) + ' MB';
  };

  const timeText = (ms) => {
    try {
      return new Date(ms).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return '';
    }
  };

  if (typeof claudePlugins === 'undefined') return;

  claudePlugins.registerSettingsPage(PLUGIN_ID, {
    async render(container, ui) {
      const lang = ui.lang || 'zh-CN';
      const text = TEXT[lang] || TEXT.en;
      let state;
      try {
        state = await claudePlugins.invoke(PLUGIN_ID, 'getState');
      } catch (err) {
        container.append(HTML('div', { class: 'llcc-muted', text: text.errorPrefix + (err && err.message ? err.message : err) }));
        return;
      }

      let logFilter = 'all';
      const openIds = new Set();
      let resultTimer = 0;
      const resultLine = HTML('span', { role: 'status', style: 'font-size:12px;line-height:18px;color:var(--cds-text-success);' });
      const showResult = (message, ok = true) => {
        resultLine.style.color = ok ? 'var(--cds-text-success)' : 'var(--cds-text-danger)';
        resultLine.textContent = message;
        clearTimeout(resultTimer);
        resultTimer = setTimeout(() => { resultLine.textContent = ''; }, 5000);
      };

      const statusIcon = (ok) => {
        const color = ok === true ? '#3fb950' : ok === false ? '#f85149' : '#8b949e';
        const glyph = ok === true ? '✓' : ok === false ? '✕' : '…';
        return HTML('span', {
          style: 'display:inline-flex;align-items:center;justify-content:center;width:17px;height:17px;flex:none;border-radius:50%;background:' + color + '1f;color:' + color + ';font-size:12px;font-weight:700;line-height:1;',
          text: glyph,
        });
      };

      const hookChip = (label, ok) => HTML('span', {
        title: label + ': ' + (ok === true ? text.hookOn : ok === false ? text.hookOff : '…'),
        style: 'display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:2px 9px 2px 5px;border-radius:999px;background:rgba(127,127,127,.12);font-size:12px;line-height:18px;white-space:nowrap;',
      }, statusIcon(ok), HTML('span', { text: label }));

      const pill = (label, color, extraStyle) => HTML('span', {
        style: 'display:inline-flex;align-items:center;min-height:20px;padding:1px 8px;border-radius:999px;font-size:11px;font-weight:600;line-height:16px;white-space:nowrap;'
          + 'background:' + color + '1f;color:' + color + ';' + (extraStyle || ''),
        text: label,
      });

      const channelName = (channel) => {
        const row = CHANNEL_ROWS.find(([key]) => key === channel);
        return row ? text[row[3]] : '';
      };

      const channelOf = (entry) => {
        if (entry.channel) return entry.channel;
        if (entry.source === 'crashReporter') return 'crash';
        return null;
      };

      const sourceLabel = (source, host) => {
        if (source === 'fetch') return 'net.fetch';
        if (source === 'nodeFetch') return 'global fetch (undici)';
        if (source === 'request') return 'net.request';
        if (source === 'websocket') return 'net.WebSocket';
        if (source === 'webRequest') return 'webRequest';
        if (source === 'crashReporter') return 'crashReporter.start';
        if (source === 'native') return host === 'node-os' ? 'node os' : 'claude-native';
        if (source === 'cli') return 'Claude Code spawn';
        return String(source || '');
      };

      const kvRow = (label, value, mono) => HTML('div', { style: 'display:flex;gap:8px;font-size:12px;line-height:18px;min-width:0;' },
        HTML('span', { class: 'llcc-muted', style: 'flex:none;width:112px;', text: label }),
        mono
          ? HTML('code', { style: 'min-width:0;user-select:text;', text: value })
          : HTML('span', { style: 'min-width:0;overflow-wrap:anywhere;user-select:text;', text: value }));

      const logRow = (entry) => {
        const details = document.createElement('details');
        details.style.cssText = 'border-bottom:1px solid color-mix(in srgb,currentColor 10%,transparent);';
        if (entry.id && openIds.has(entry.id)) details.open = true;
        details.addEventListener('toggle', () => {
          if (!entry.id) return;
          if (details.open) openIds.add(entry.id);
          else openIds.delete(entry.id);
        });
        const channel = channelOf(entry);
        const tag = entry.blocked
          ? pill(text.blockedTag + (channel ? ' · ' + channelName(channel) : ''), '#f85149')
          : pill(text.allowedTag + (channel ? ' · ' + channelName(channel) : ''), '#3fb950');
        const statusText = entry.status !== null && entry.status !== undefined
          ? String(entry.status)
          : (entry.error ? 'ERR' : '—');
        const statusColor = entry.status !== null && entry.status !== undefined
          ? (entry.status >= 200 && entry.status < 400 ? '#3fb950' : '#f85149')
          : (entry.error ? '#f85149' : '#8b949e');
        const summary = document.createElement('summary');
        summary.style.cssText = 'display:flex;align-items:center;gap:8px;padding:7px 10px;cursor:pointer;min-width:0;flex-wrap:wrap;';
        const summaryParts = [
          HTML('span', { class: 'pg-chevron', style: 'color:var(--cds-text-secondary);font-size:11px;', text: '▶' }),
          HTML('span', { class: 'llcc-muted', style: 'flex:none;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;', text: timeText(entry.at) }),
          HTML('span', { style: 'flex:none;font-size:11px;font-weight:700;line-height:16px;letter-spacing:.02em;', text: entry.method || 'GET' }),
          HTML('span', {
            style: 'flex:1 1 180px;min-width:0;font-size:12px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
            title: entry.url,
            text: entry.host || entry.path ? (entry.host || '') + (entry.path || '') : (entry.url || ''),
          }),
          tag,
          HTML('span', { style: 'flex:none;min-width:30px;text-align:end;font-size:11px;font-weight:600;line-height:16px;font-variant-numeric:tabular-nums;color:' + statusColor + ';', text: statusText }),
        ];
        if (entry.bytes) {
          summaryParts.push(HTML('span', { class: 'llcc-muted', style: 'flex:none;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;', text: formatBytes(entry.bytes) }));
        }
        summary.append(...summaryParts);

        const body = document.createElement('div');
        body.style.cssText = 'display:flex;flex-direction:column;gap:4px;padding:4px 12px 12px 30px;min-width:0;';
        body.append(
          kvRow(text.detailUrl, entry.url || '—', true),
          kvRow(text.detailSource, sourceLabel(entry.source, entry.host) + ' · ' + (entry.hostKind === 'claude' ? text.kindClaude : entry.hostKind === 'local' ? text.kindLocal : text.kindTelemetry)),
          kvRow(text.detailStatus, statusText),
          kvRow(text.detailRequestSize, formatBytes(entry.bytes || 0)),
          kvRow(text.detailResponseSize, entry.responseBytes ? formatBytes(entry.responseBytes) : '—'));
        if (entry.error) body.append(kvRow(text.detailError, entry.error));
        const nativeProxy = entry.source === 'native' && entry.channel === 'systemProxy' && entry.blocked === true;
        const noteText = nativeProxy ? text.nativeProxyNote : entry.note;
        if (noteText) body.append(kvRow(text.detailNote, noteText));
        if (Array.isArray(entry.headers) && entry.headers.length) {
          body.append(HTML('div', { style: 'display:flex;gap:8px;font-size:12px;line-height:18px;' },
            HTML('span', { class: 'llcc-muted', style: 'flex:none;width:112px;', text: text.detailHeaders }),
            HTML('div', { style: 'display:flex;flex-direction:column;gap:2px;min-width:0;' },
              ...entry.headers.map(([name, value]) => HTML('code', { style: 'min-width:0;user-select:text;', text: name + ': ' + value })))));
        }
        body.append(HTML('div', { style: 'display:flex;flex-direction:column;gap:4px;margin-top:2px;min-width:0;' },
          HTML('span', { class: 'llcc-muted', style: 'font-size:12px;line-height:18px;', text: entry.source === 'native' ? text.detailReturned : text.detailBody }),
          entry.bodyPreview
            ? HTML('pre', { text: entry.bodyPreview })
            : HTML('span', { class: 'llcc-muted', style: 'font-size:12px;line-height:18px;', text: entry.source === 'native' ? text.detailNoReturned : text.detailNoBody })));

        details.append(summary, body);
        return details;
      };

      const card = (label, valueText, detailText) => HTML('div', {
        class: 'llcc-card',
        style: 'flex-direction:column;gap:4px;padding:11px 13px;min-width:0;',
      },
        HTML('span', { class: 'llcc-muted', style: 'font-size:11px;line-height:16px;', text: label }),
        HTML('strong', { style: 'font-size:20px;line-height:26px;font-weight:700;font-variant-numeric:tabular-nums;', text: valueText }),
        detailText ? HTML('span', { class: 'llcc-muted', style: 'font-size:11px;line-height:16px;', text: detailText }) : null);

      const toggleWithKey = (key, value, handler) => {
        const node = ui.toggle(value, handler);
        node.dataset.pgFocus = key;
        return node;
      };

      // Created once so the button keeps its focus when the page is redrawn.
      const blockAllButton = ui.button(text.blockAllNow, async () => {
        try {
          state = await claudePlugins.invoke(PLUGIN_ID, 'blockAllNow');
          draw();
          blockAllButton.focus({ preventScroll: true });
          showResult('✓ ' + text.blockedDone);
        } catch (err) {
          showResult('✕ ' + (err && err.message ? err.message : err), false);
        }
      }, { primary: true });
      blockAllButton.dataset.pgFocus = 'block-all';
      blockAllButton.style.cssText = 'justify-content:center;min-height:36px;padding:8px 16px;font-weight:600;';

      function draw() {
        const s = state.settings;
        const channels = s.channels;
        const hooks = state.hooks || {};
        const stats = state.stats || {};
        const by = stats.byChannel || {};
        const active = container.contains(document.activeElement) ? document.activeElement : null;
        const focusKey = active && active.dataset ? active.dataset.pgFocus : null;

        const allBlocked = s.enabled && CHANNEL_KEYS.every((key) => channels[key] === true);
        const anyBlocked = s.enabled && CHANNEL_KEYS.some((key) => channels[key] === true);
        const statusLabel = allBlocked ? text.statusAllBlocked : anyBlocked ? text.statusPartial : text.statusOff;
        const statusColor = allBlocked ? '#3fb950' : anyBlocked ? '#d29922' : '#f85149';
        const envOk = hooks.env === true ? true : (s.enabled && channels.eventLogging ? false : null);

        const headerCard = HTML('div', { class: 'llcc-card', style: 'flex-direction:column;gap:10px;padding:14px 16px;' },
          HTML('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' },
            HTML('h3', { style: 'margin:0;font-size:17px;line-height:23px;font-weight:700;', text: text.title }),
            pill(statusLabel, statusColor)),
          HTML('span', { class: 'llcc-muted', style: 'font-size:12px;line-height:18px;', text: text.subtitle }),
          HTML('div', { style: 'display:flex;flex-wrap:wrap;gap:6px 10px;' },
            hookChip(text.hookFetch, hooks.netFetch === true ? true : false),
            hookChip(text.hookNodeFetch, hooks.nodeFetch === true ? true : false),
            hookChip(text.hookRequest, hooks.netRequest === true ? true : false),
            hookChip(text.hookWebSocket, hooks.netWebSocket === true ? true : false),
            hookChip(text.hookWebRequest, hooks.webRequest === true ? true : false),
            hookChip(text.hookCrash, hooks.crashReporter === true ? true : false),
            hookChip(text.hookNativeProxy, hooks.nativeProxy === true ? true : false),
            hookChip(text.hookOsInfo, hooks.osInfo === true ? true : false),
            hookChip(text.hookTimezone, hooks.timezone === true ? true : false),
            hookChip(text.hookEnv, envOk),
            hookChip(text.hookClaudeCode, hooks.claudeCode === true ? true : false)),
          HTML('span', { class: 'llcc-muted', style: 'font-size:11px;line-height:16px;overflow-wrap:anywhere;', text: fmt(text.statusSaved, { file: state.storage && state.storage.file ? state.storage.file : 'plugin-host.json' }) }));

        const blockCard = HTML('div', {
          class: 'llcc-card',
          style: 'flex-direction:column;align-items:stretch;gap:12px;padding:18px;border-color:color-mix(in srgb,#d97757 45%,transparent);background:color-mix(in srgb,#d97757 9%,transparent);',
        },
          HTML('div', { style: 'display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px;' },
            HTML('div', { style: 'display:flex;flex-direction:column;gap:4px;flex:1 1 260px;min-width:0;' },
              HTML('h3', { style: 'margin:0;font-size:16px;line-height:22px;font-weight:700;', text: text.blockCardTitle }),
              HTML('span', { class: 'llcc-muted', style: 'font-size:12px;line-height:18px;', text: text.blockCardHint }),
              resultLine),
            HTML('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;' }, blockAllButton)));

        const settingsGroup = ui.group(text.settingsTitle,
          ui.row({ title: text.masterTitle, description: text.masterHint },
            toggleWithKey('master', s.enabled, async (on) => {
              state = await claudePlugins.invoke(PLUGIN_ID, 'setEnabled', on);
              draw();
            })),
          ...CHANNEL_ROWS.map(([key, titleKey, hintKey]) => ui.row(
            { title: text[titleKey], description: text[hintKey] },
            toggleWithKey('channel-' + key, channels[key] === true, async (on) => {
              state = await claudePlugins.invoke(PLUGIN_ID, 'setChannel', key, on);
              draw();
            }))),
          ui.row({ title: text.timezoneTitle, description: text.timezoneHint },
            (() => {
              const zones = Array.isArray(state.timezones) && state.timezones.length ? state.timezones : [s.timezone || 'UTC'];
              if (!zones.includes(s.timezone)) zones.unshift(s.timezone);
              const select = ui.select(zones.map((zone) => [zone, zone]), s.timezone || 'UTC', async (value) => {
                try {
                  state = await claudePlugins.invoke(PLUGIN_ID, 'setTimezone', value);
                  draw();
                  showResult('✓ ' + text.timezoneSaved);
                } catch (err) {
                  showResult('✕ ' + (err && err.message ? err.message : err), false);
                }
              });
              select.dataset.pgFocus = 'timezone';
              select.setAttribute('aria-label', text.timezoneTitle);
              select.style.minWidth = '220px';
              return select;
            })()),
          ui.row({ title: text.observeTitle, description: fmt(text.observeHint, { n: state.limits ? state.limits.entries : 300 }) },
            toggleWithKey('observe', s.observe, async (on) => {
              state = await claudePlugins.invoke(PLUGIN_ID, 'setObserve', on);
              draw();
            })));

        const statsGrid = HTML('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;' },
          card(text.statBlocked, String(stats.blocked || 0), fmt(text.statRecorded, { n: stats.recorded || 0 })),
          ...CHANNEL_ROWS.map(([key, , , , statKey, detailLabel]) => card(
            text[statKey],
            String((by[key] && by[key].blocked) || 0),
            detailLabel)),
          card(text.statAllowed, String(stats.allowed || 0), 'Claude / Anthropic'));

        const filterSelect = ui.select([
          ['all', text.filterAll],
          ['blocked', text.filterBlocked],
          ['allowed', text.filterAllowed],
          ...CHANNEL_ROWS.map(([key, , , filterKey]) => [key, text[filterKey]]),
        ], logFilter, (value) => {
          logFilter = value;
          draw();
        });
        filterSelect.dataset.pgFocus = 'log-filter';
        filterSelect.setAttribute('aria-label', text.logTitle);
        filterSelect.style.minWidth = '150px';

        const clearButton = ui.button(text.clearLog, async () => {
          state = await claudePlugins.invoke(PLUGIN_ID, 'clearLog');
          openIds.clear();
          draw();
          showResult('✓ ' + text.cleared);
        });
        clearButton.dataset.pgFocus = 'clear-log';

        const entries = Array.isArray(state.entries) ? state.entries : [];
        const filtered = entries.filter((entry) => {
          if (logFilter === 'all') return true;
          if (logFilter === 'blocked') return entry.blocked === true;
          if (logFilter === 'allowed') return entry.blocked !== true;
          return channelOf(entry) === logFilter;
        }).slice().reverse();

        const logHead = HTML('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:space-between;' },
          HTML('div', { style: 'display:flex;flex-direction:column;gap:2px;min-width:0;' },
            HTML('h3', { style: 'margin:0;font-size:16px;line-height:22px;font-weight:700;', text: text.logTitle }),
            HTML('span', { class: 'llcc-muted', style: 'font-size:12px;line-height:18px;', text: text.logHint })),
          HTML('div', { style: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;' }, filterSelect, clearButton));

        const logBox = HTML('div', {
          class: 'pg-log llcc-card',
          style: 'flex-direction:column;align-items:stretch;padding:0;max-height:520px;overflow:auto;',
        }, ...(filtered.length ? filtered.map(logRow) : [
          HTML('div', { class: 'llcc-muted', style: 'padding:18px 14px;font-size:12px;line-height:18px;', text: text.logEmpty }),
        ]));

        const scopeNote = HTML('span', {
          class: 'llcc-muted',
          style: 'font-size:11px;line-height:16px;padding:0 2px;',
          text: text.footerScope,
        });

        const fragment = document.createDocumentFragment();
        fragment.append(
          HTML('style', { text: LOG_STYLE }),
          HTML('div', { style: 'display:flex;flex-direction:column;gap:14px;' },
            headerCard,
            blockCard,
            settingsGroup,
            statsGrid,
            logHead,
            logBox,
            scopeNote));

        container.replaceChildren(fragment);
        if (focusKey) {
          const node = container.querySelector('[data-pg-focus="' + focusKey + '"]');
          if (node && typeof node.focus === 'function') node.focus({ preventScroll: true });
        }
      }

      draw();

      const signature = (value) => JSON.stringify([value.settings, value.stats, value.hooks, value.entries]);
      let reading = false;
      const timer = setInterval(async () => {
        if (!container.isConnected) { clearInterval(timer); return; }
        if (reading || document.visibilityState !== 'visible') return;
        // Keep an open drop-down usable; the next turn updates after it closes.
        const active = container.contains(document.activeElement) ? document.activeElement : null;
        if (active && active.matches && active.matches('select.llcc-field')) return;
        reading = true;
        try {
          const before = state;
          const next = await claudePlugins.invoke(PLUGIN_ID, 'getState');
          if (state !== before) return;
          if (signature(next) !== signature(state)) {
            state = next;
            draw();
          }
        } catch { /* tried again at the next turn */ } finally {
          reading = false;
        }
      }, REFRESH_TIME);

      return () => {
        clearInterval(timer);
        clearTimeout(resultTimer);
      };
    },
  });
})();
