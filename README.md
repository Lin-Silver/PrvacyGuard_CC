# Privacy Guard

基于 [LiteLoaderCC](https://github.com/LiteLoaderCC/LiteloaderCC) 插件框架构建的 Claude Desktop 隐私插件（内置插件 `privacy-guard`，当前版本 `1.6.0`）。本仓库的 [`LiteLoaderCC/`](LiteLoaderCC/) 子目录是 LiteLoaderCC 分支源码快照。

**简体中文** · [English](README.en.md)

<p align="center">
  <img src="docs/privacy-guard-ui.png" alt="Privacy Guard 设置页" width="820">
</p>

官方内置插件 [Anti Check](https://github.com/LiteLoaderCC/LiteloaderCC-AntiCheck) 负责展示和 mock Claude 的设备检查（`device_check_token` / `umber-finch`，包括设备检查里的本机信息字段）。Privacy Guard 补齐 Anti Check 不具备的功能，两者可同时启用。

## 相比 Anti Check 新增的功能

| 功能 | 说明 |
| --- | --- |
| 默认拦截 11 个遥测/辅助外发通道 | 事件日志、Datadog RUM、崩溃/Sentry、自动更新检查、Google 连接器图标、听写、OTLP、网页产品分析、Claude Code CLI 遥测等；在 Electron 网络层直接返回合成响应（Claude Code 在启动环境层注入关闭开关），每个通道独立开关，默认全部开启 |
| 流量查看 | 设置页内置内存日志（最新 300 条）：时间、来源、URL、通道、拦截/放行、状态码、脱敏请求头、请求体预览，可按通道/状态筛选 |
| 一键永久拦截 | 设置页按钮一键打开总开关与全部通道并写入 `plugin-host.json`，重启与更新后仍生效 |
| Windows 系统代理探测伪装 | 拦截 `claude-native.readWindowsProxySetting`，返回与官方"未检测到代理"一致的 `{autoDetect:false, pacAddress:false, fixed:false}`（`proxy_setting: "none"`） |
| 全局时区伪装 | 在 GUI 选择时区（默认 UTC，60 个常用 IANA 时区）实时生效：主进程 `TZ`/`Intl`、渲染主框架/子帧/Worker、`anthropic-client-timezone` 请求头；不修改 Windows 实际时区（Anti Check 仅在设备检查字段 `d21` 中改时区） |
| 设备检查之外的运行时标识伪装 | 全局钩住 `os.cpus()` 型号、`os.hostname()`、`readRegistryValues`（MachineGuid/系统版本）、普通请求的设备请求头与更新检查 `device_id`/`os_version`（Anti Check 只改设备检查链路） |
| Claude Code CLI 遥测拦截 | 对 Claude Desktop 启动的每个 Claude Code 进程（主进程 `child_process.spawn` 与 `cli-spawn-host` 消息），在启动环境强制写入 8 个关闭开关：`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`、`DISABLE_TELEMETRY`、`DO_NOT_TRACK`、`DISABLE_ERROR_REPORTING`、`DISABLE_GROWTHBOOK`、`DISABLE_AUTOUPDATER`、`CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY`、`DISABLE_FEEDBACK_COMMAND`，同时写入宿主进程环境；关闭事件日志、Datadog 事件与错误、用量指标、GrowthBook、自动更新、会话分享、`/feedback` 与 bootstrap（Anti Check 只在 Network Inspector 代理里改写部分遥测字段，不阻止上报；终端直接运行的 `claude` 不在范围内） |
| 缓存与缓存主机名清理 | `tools/cleanup-caches.cjs` 一次性清理本地缓存，并移除 `claude_desktop_config.json` 中缓存的真实计算机名 |

## 安装

- 使用 LiteLoaderCC 安装器（[`LiteLoaderCC/`](LiteLoaderCC/) 为分支源码）注入后启动 Claude：设置 → LiteLoaderCC → Privacy Guard。
- 或从 [Releases](https://github.com/Lin-Silver/PrvacyGuard_CC/releases) 下载最小便携版 `LiteLoaderCC-Installer-v1.6.0-windows-x64-portable.zip`（Windows x64，约 3.1 MB，解压到任意路径即可用）：双击其中的 `reinject-claude.bat`，它会自动检测 Claude Desktop、关闭 Claude、注入 LiteLoaderCC、取消自动修复计划任务并重新启动 Claude（需要管理员权限；无需安装，数据在解压目录旁的 `LiteLoaderCC\`）。
- 或把根目录插件文件（`plugin.json`、`main.cjs`、`logic.cjs`、`hooks.cjs`、`renderer.js`、`timezone-mainworld.js`、`timezone-preload.cjs`、`icon.svg`）复制到插件目录的 `privacy-guard/`（默认 `%APPDATA%\LiteLoaderCC\plugins\privacy-guard`），重启 Claude。

设置保存在 `plugins/plugin-host.json` 的 `privacy-guard` 键下（`enabled`、`observe`、`channels`、`timezone`）。详见 [TECHNICAL.md](TECHNICAL.md)。

## 目录与测试

| 路径 | 内容 |
| --- | --- |
| 根目录插件文件 | Privacy Guard 插件本体（1.6.0） |
| `TECHNICAL.md`、`docs/` | 技术文档、脱敏审计记录与设置页截图 |
| `tests/` | Node 单元测试（38 项）、Electron 集成测试（63 项）、渲染测试（32 项） |
| `tools/cleanup-caches.cjs` | 一次性缓存清理 |
| `LiteLoaderCC/` | LiteLoaderCC 分支源码快照（loader、installer 源码、内置插件、文档、测试等） |

```bash
node --test tests/privacy-guard.test.cjs          # 38/38
electron tests/electron                           # 63/63
electron tests/electron/renderer-app              # 32/32
cd LiteLoaderCC && node --test tests/*.test.cjs   # 61 通过，1 跳过
```

## 限制与许可证

- 非官方项目，与 Anthropic 无关；修改客户端上报可能违反服务条款。
- Claude Code CLI 通过启动环境开关关闭遥测，不修改模型请求本身（`device_id`、`session_id`、工作目录、git 状态等无法关闭）；终端中直接运行的 `claude` 不由本插件拦截。
- 许可证：[AGPL-3.0 + No-Claude Addendum](LICENSE)。
