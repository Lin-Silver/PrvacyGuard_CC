# LiteLoaderCC Installer

<p align="center"><a href="README.md">简体中文</a> · <strong>English</strong></p>

[LiteLoaderCC](../README.en.md) · [Window and settings](#window-and-settings) · [Windows](#windows) · [macOS](#macos) · [Linux](#linux) · [Build notes](#build-notes) · [Files](#files)

The installer is a separate Tauri 2 application for Windows, macOS, and Linux. It shows the detected Claude Desktop version, install location, current loader status, and a live activity log. To manage individual plugins, open **LiteLoaderCC** inside Claude instead.

> [!IMPORTANT]
> This unofficial installer changes local application files. Keep the backup for your version of Claude until you restore the original. Closing the installer alone does not undo changes.

## Window and settings

The default window is 520 × 344. Use the title bar to refresh the installation status or switch between light, dark, and system appearance. The theme is remembered. The animated logo respects reduced motion.

- **Language:** Open **Advanced** to choose English, Simplified Chinese, Traditional Chinese, or the system default. Unsupported system languages fall back to English.
- **Plugin folder:** You can open the current folder, select another one, or restore the default. Restart Claude for changes to take effect. Changing folders does not migrate user plugins or their settings. The `CLAUDE_PLUGIN_HOME` environment variable takes precedence.
- **Network proxy:** An invalid setting may prevent startup. If the configured proxy is unavailable, connections fail rather than silently switching to a direct connection. Local addresses and independent tools may behave differently.
- **Claude mode (macOS):** Subscription and third-party deployments use different data folders. Changing this setting requires Claude to be closed. Administrator-managed deployments take precedence.

## Windows

The installer requests administrator privileges. A disabled switch can mean that Claude is missing or that the installer lacks permission. Check the status message first. The activity log keeps the latest 500 lines.

### Updates and recovery

Fully quit Claude, including its tray process, before changing installation state. Switching the loader off restores the backed-up application files for that version. It does **not** restore the original Windows file ownership or ACLs. A missing backup may require reinstalling Claude.

Claude updates install into version-specific directories. Check the detected version again after an update. Start Claude from the Start menu, its normal shortcut, or its Windows app execution alias. Launching the inner executable directly can omit the MSIX package identity.

### Patch Keeper

Store updates replace the whole Claude package folder, which removes the patch. After enabling, the installer registers the scheduled task `LiteLoaderCC Patch Keeper` (at logon and every 30 minutes, highest privileges, no UAC prompt). It runs the installer with `--patch-keeper` in the background: when the patch is intact it exits silently; when Claude was updated or the loader is outdated it re-applies the patch and backs up the new version; while Claude is running it writes a line to the log and retries on the next run. The log is `<data root>\logs\patch-keeper.log`, rotated to `.old` past 256 KB.

Turning the switch off unregisters the task and removes the `patchKeeper` setting. Without that setting the keeper changes nothing, so a patch you restored by hand stays removed. The task is stored by Windows Task Scheduler in `C:\Windows\System32\Tasks`. A successful enable also removes backups of other Claude versions from `<data root>\backup\`.

### Hot updates and automatic updates

- **Plugin hot update**: the "Check for updates" action in LiteLoaderCC's settings page asks jsDelivr for the newest tag of each plugin repository (e.g. anti-check) and of LiteLoaderCC, downloads and verifies the files (SHA-256) and writes them into the plugin directory; they are used from the next start.
- **Automatic updates**: about 20 s after start and every 6 hours, `liteloader-home` checks those sources by itself; newer plugin versions are written automatically, and when LiteLoaderCC has a new tag the official `loader/plugin-host/` files are downloaded into `<data root>/loader/plugin-host/`. Set `"autoUpdate": false` in the `liteloader-home` settings of `<data root>/plugins/plugin-host.json` to switch this off.
- **Hot update of LiteLoaderCC itself**: at start, `plugin-loader.cjs` (the bootstrap inside `app.asar`) loads the plugin host from `<data root>/loader/plugin-host/` when `main.cjs`, `runtime-preload.cjs` and `state-store.cjs` are all there, and falls back to the built-in copy otherwise (or when the hot copy fails). The loader update card also offers "Hot update to vX" next to the installer download button.
- **Portable features are kept**: a hot update replaces only the three plugin-host files. The files that decide where data lives (`plugin-loader.cjs`, `settings.cjs`, `plugin-home.cjs`) always come from this repository's build embedded in `app.asar`, so a later official host update keeps the portable data root, the data-root marker and Patch Keeper. The installer's built-in plugin copy only replaces older versions, so hot-updated plugins are not downgraded.
- This repository merges upstream LiteLoaderCC (v1.3.1, including Linux support) while keeping its portable and Patch Keeper changes.

### Portable use

When the installer runs from a drive other than the system drive, it keeps its data next to itself in `<installer folder>\LiteLoaderCC\`, including temporary files and the WebView2 cache. Set `LITELOADERCC_HOME` to choose another location. See [Files](#files) for the full rule and layout.

## macOS

**First launch.** The installer's ad hoc signature lets macOS check the app bundle's integrity. It does not verify the developer's identity or provide Apple notarization.

- If macOS cannot verify the developer, review [Apple's guidance](https://support.apple.com/en-us/102445). Only if you trust the download, use **System Settings → Privacy & Security → Open Anyway** for this installer when offered.
- If macOS reports damage or malware, stop and contact the maintainers with the release version and alert text.

The installer looks in `/Applications` and then the current user's Applications folder. The released app runs on both Intel and Apple silicon.

| Choice | What it means |
| --- | --- |
| Original app | The installer keeps the original in a backup. Restore it before updating Claude. |
| Separate copy | The original stays in place. Turning the loader off removes the separate app, not its separate user data. |
| Shared data | Both apps use the same Claude data folder. Do not run them at the same time. |
| Separate data | The copy has its own Claude data folder and needs a fresh sign-in. The `~/.claude` directory is still shared. |

A modified copy does not carry Anthropic's original signature. macOS can ask again for app permissions or Keychain access, and features tied to the original entitlements may not work. Check for an unanswered macOS prompt if the window stays blank on first launch.

## Linux

The installer supports the official Claude Desktop package on Ubuntu 22.04, Debian 12, and later, on x86_64 and arm64. Install the package for your architecture, then open LiteLoaderCC Installer from the application menu:

```sh
sudo apt install ./LiteLoaderCC-Installer-*.deb
```

Claude's files belong to root, so your system asks for a password when you use the switch. The installer backs up the original `app.asar` and replaces only that file. Updating Claude through apt puts the original back; turn the loader on again afterwards. Removing the installer package does not restore Claude, so turn the loader off first. Whether a plugin works on Linux depends on the plugin.

## Build notes

The static [frontend](ui/) uses [Tauri configuration](src-tauri/tauri.conf.json) and a [Rust backend](src-tauri/src/). All platforms share the UI and log format. Platform configuration overrides the window settings, so keep the platform files and frontend dimensions consistent.

- **Windows:** Windows 10 or 11, stable Rust with MSVC, Visual Studio C++ Build Tools, WebView2, and Node.js for the pinned Tauri CLI.
- **macOS:** Rust and the Xcode command-line tools. Releases are built with `--target universal-apple-darwin`, which needs both Rust targets.
- **Linux:** Rust, Node.js, and `libwebkit2gtk-4.1-dev`. Build with `--bundles deb`.
- **UI copy:** Run `node installer/check-i18n.mjs` from the repository root after editing strings. The translations live in [ui/i18n.js](ui/i18n.js).

The [package scripts](package.json) use Tauri CLI 2.9.1. The loader and built-in plugins are embedded at build time; changing their source requires a fresh installer build. `builtin-plugins/anti-check` is a Git submodule, so run `git submodule update --init` from the repository root before the first build. The Windows executable needs its accompanying resources. Keep these together when moving a build.

## Files

The data root is chosen in this order; the installer and the loader use the same rule:

| Order | Condition | Data root |
| --- | --- | --- |
| 1 | `LITELOADERCC_HOME` is set | `%LITELOADERCC_HOME%` |
| 2 | The installer runs from a drive other than the system drive (usually `C:`) | `<installer folder>\LiteLoaderCC\` |
| 3 | An older `%APPDATA%\LiteLoaderCC` exists | `%APPDATA%\LiteLoaderCC\` |
| 4 | Otherwise | `%APPDATA%\LiteLoaderCC\` |

On first use of a new root, the old `settings.json` and `plugins/` are copied over, but not the backups; backups in the old location are still used for restoring when the new root has none. The loader finds the root through `dataRoot` stored in the patched app: inside `app.asar` (`loader/liteloadercc.json`) on Windows, and in the bundle marker `Contents/Resources/liteloadercc.json` on macOS.

| Purpose | Location |
| --- | --- |
| Settings | `<data root>\settings.json` |
| Windows application backups | `<data root>\backup\<version>\` |
| Windows shortcut backups | `<data root>\backup\shortcuts\<timestamp>\` |
| Windows logs | `<data root>\logs\loader.log` (or `LITELOADERCC_LOG`), `<data root>\logs\patch-keeper.log` |
| macOS settings and plugins | `~/Library/Application Support/LiteLoaderCC/` unless `LITELOADERCC_HOME` says otherwise |
| macOS original app backup | `<data root>/backup.noindex/Claude.original` |
| Linux settings and plugins | `~/.config/LiteLoaderCC/` (or the same folder in `XDG_CONFIG_HOME`) unless `LITELOADERCC_HOME` says otherwise |
| Linux original `app.asar` | `/var/lib/liteloadercc/app.asar.original` |
| Host log and plugin settings | `plugin-host.log` and `plugin-host.json` inside the active plugin folder |

Loader logs rotate to `.old` past 2 MB, the host log past 4 MB. Claude's own files (in the WindowsApps package on Windows) and the Claude Code settings in `~/.claude/settings.json` (which respects `CLAUDE_CONFIG_DIR`) are not part of the data root.

For the full platform implementation notes, see the [Chinese reference](README.md).
