use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter};

#[cfg(any(target_os = "windows", target_os = "linux"))]
mod asar;
mod builtin_plugins;
#[cfg(target_os = "macos")]
mod bundle;
#[cfg(target_os = "macos")]
mod claude_mode;
#[cfg(target_os = "macos")]
mod drawer;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;
mod plugin_home;
mod proxy;
mod settings;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as platform;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Target {
    #[default]
    InPlace,
    Copy,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Data {
    #[default]
    Shared,
    Separate,
}

/// How plugins are enabled. Windows and Linux always modify the installed app.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct Launch {
    target: Target,
    data: Data,
}

#[derive(Debug, Clone, Copy)]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
enum Action {
    Status,
    Enable(Launch),
    Disable,
}

/// Serializes helper runs so two actions never touch the installation at once.
static HELPER_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(flatten)]
    details: platform::Details,
    #[serde(default)]
    pub enabled: bool,
    pub installed: bool,
    pub install_path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct LogEvent {
    level: String,
    message: String,
}

/// Where log lines go: the installer window while it runs, or a file for the
/// windowless `--enable`/`--disable` modes used by the manual scripts.
#[derive(Clone)]
pub(crate) struct LogSink {
    app: Option<AppHandle>,
    file: Option<std::sync::Arc<Mutex<fs::File>>>,
}

impl LogSink {
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) fn none() -> Self {
        Self { app: None, file: None }
    }

    pub(crate) fn app(app: &AppHandle) -> Self {
        Self { app: Some(app.clone()), file: None }
    }

    /// Appends to `path`, which is kept as `.old` once it has grown past `max_bytes`.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) fn file(path: &Path, max_bytes: u64) -> Self {
        let mut sink = Self::none();
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if fs::metadata(path).is_ok_and(|m| m.len() > max_bytes) {
            if let Some(name) = path.file_name() {
                let mut rotated = name.to_os_string();
                rotated.push(".old");
                let _ = fs::rename(path, path.with_file_name(rotated));
            }
        }
        if let Ok(file) = fs::OpenOptions::new().create(true).append(true).open(path) {
            sink.file = Some(std::sync::Arc::new(Mutex::new(file)));
        }
        sink
    }

    pub(crate) fn emit(&self, level: &str, message: &str) {
        if let Some(app) = &self.app {
            let _ = app.emit(
                "log",
                LogEvent { level: level.to_owned(), message: message.to_owned() },
            );
        } else if let Some(file) = &self.file {
            use std::io::Write;
            if let Ok(mut file) = file.lock() {
                let _ = writeln!(file, "[{level}] {message}");
            }
        }
    }
}

fn emit_log(app: &AppHandle, level: &str, message: &str) {
    LogSink::app(app).emit(level, message);
}

#[derive(Serialize)]
struct Response {
    mode: &'static str,
    #[serde(flatten)]
    status: Status,
}

async fn dispatch(app: AppHandle, action: Action) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = HELPER_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let status = platform::run(&app, action)?;
        if matches!(action, Action::Enable(_)) && status.enabled {
            builtin_plugins::install(&app);
        }
        #[cfg(target_os = "windows")]
        record_keeper(&app, action, status.enabled);
        Ok(Response {
            mode: platform::MODE,
            status,
        })
    })
    .await
    .map_err(|error| format!("后台任务失败 {error}"))?
}

#[tauri::command]
async fn get_status(app: AppHandle) -> Result<Response, String> {
    dispatch(app, Action::Status).await
}

#[tauri::command]
async fn set_enabled(
    app: AppHandle,
    enabled: bool,
    launch: Option<Launch>,
) -> Result<Response, String> {
    dispatch(
        app,
        if enabled {
            Action::Enable(launch.unwrap_or_default())
        } else {
            Action::Disable
        },
    )
    .await
}

/// Remembers whether Patch Keeper should keep the patch applied. Only a
/// successful enable turns it on; switching off forgets it, so the keeper
/// never re-applies a patch the user removed.
#[cfg(target_os = "windows")]
fn record_keeper(app: &AppHandle, action: Action, enabled: bool) {
    let root = match settings::data_root(app) {
        Ok(root) => root,
        Err(e) => return emit_log(app, "warn", &format!("无法保存自动修复设置，{e}")),
    };
    let result = match action {
        Action::Enable(_) if enabled => settings::save(&root, "patchKeeper", Some("1")),
        Action::Disable => settings::save(&root, "patchKeeper", None),
        _ => Ok(()),
    };
    if let Err(e) = result {
        emit_log(app, "warn", &format!("无法保存自动修复设置，{e}"));
    }
}

/// Runs after Claude was modified: records that the user wants the patch
/// re-applied automatically, and copies the built-in plugins.
#[cfg(target_os = "windows")]
fn after_enable(sink: &LogSink, root: &Path) {
    if let Err(e) = settings::save(root, "patchKeeper", Some("1")) {
        sink.emit("warn", &format!("无法保存自动修复设置，{e}"));
    }
    match plugin_home::current_at(root) {
        Ok(home) => builtin_plugins::install_at(&home.path, &|level, message| sink.emit(level, message)),
        Err(e) => sink.emit("warn", &format!("无法复制内置插件，{e}")),
    }
}

/// Runs one action for a headless run and records the Patch Keeper choice.
#[cfg(target_os = "windows")]
fn apply(sink: &LogSink, root: &Path, action: Action) -> Result<Status, String> {
    let status = platform::run_with(sink, None, root, action)?;
    match action {
        Action::Enable(_) if status.enabled => after_enable(sink, root),
        Action::Disable => {
            if let Err(e) = settings::save(root, "patchKeeper", None) {
                sink.emit("warn", &format!("无法保存自动修复设置，{e}"));
            }
        }
        _ => {}
    }
    Ok(status)
}

/// `--enable`, `--disable` or `--patch-keeper`: the same actions as the window,
/// without a window.
#[cfg(target_os = "windows")]
fn run_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--patch-keeper") {
        Some(keeper())
    } else if args.iter().any(|arg| arg == "--enable") {
        Some(manual(Action::Enable(Launch::default())))
    } else if args.iter().any(|arg| arg == "--disable") {
        Some(manual(Action::Disable))
    } else {
        None
    }
}

/// Runs one action and returns the process exit code. Every line goes to
/// `<data root>/logs/manual.log`, which the script shows afterwards.
#[cfg(target_os = "windows")]
fn manual(action: Action) -> i32 {
    let root = settings::init();
    let log = root.join("logs").join("manual.log");
    let sink = LogSink::file(&log, 256 * 1024);
    let name = match action {
        Action::Enable(_) => "注入",
        Action::Disable => "恢复原版",
        Action::Status => return 0,
    };
    sink.emit("info", &format!(
        "=== LiteLoaderCC {} 手动{name}，数据目录 {} ===",
        env!("CARGO_PKG_VERSION"),
        root.display()
    ));
    match apply(&sink, &root, action) {
        Ok(status) if status.enabled || matches!(action, Action::Disable) => {
            sink.emit("ok", &format!("{name}完成，请重启 Claude。"));
            0
        }
        Ok(_) => {
            sink.emit("warn", "注入没有生效，请查看上面的日志");
            1
        }
        Err(message) => {
            sink.emit("error", &format!("{name}失败：{message}"));
            1
        }
    }
}

/// Patch Keeper: run by the scheduled task at logon and every 30 minutes.
/// Re-applies the patch when Claude was updated or holds an older loader.
/// Without the `patchKeeper` setting the user switched the patch off (or never
/// turned it on), so nothing is done. Lines go to `<data root>/logs/patch-keeper.log`.
#[cfg(target_os = "windows")]
fn keeper() -> i32 {
    let root = settings::init();
    let log = root.join("logs").join("patch-keeper.log");
    let file = LogSink::file(&log, 256 * 1024);
    match settings::load(&root) {
        Ok(settings) if settings.get("patchKeeper").and_then(|v| v.as_str()) == Some("1") => {}
        Ok(_) => return 0,
        Err(e) => {
            file.emit("warn", &format!("无法读取设置，本轮不处理，{e}"));
            return 1;
        }
    }
    let status = match platform::run_with(&LogSink::none(), None, &root, Action::Status) {
        Ok(status) => status,
        Err(message) => {
            file.emit("error", &format!("检测 Claude 状态失败：{message}"));
            return 1;
        }
    };
    if !status.installed || (status.enabled && !status.details.loader_outdated) {
        return 0;
    }
    if status.details.claude_running {
        file.emit("info", "Claude 正在运行，本轮跳过，稍后自动重试");
        return 0;
    }
    file.emit("step", "检测到 Claude 已更新或加载器过期，正在自动重新注入");
    match apply(&file, &root, Action::Enable(Launch::default())) {
        Ok(after) if after.enabled => {
            file.emit("ok", "自动重新注入完成，重启 Claude 后生效");
            0
        }
        Ok(_) => {
            file.emit("warn", "自动重新注入没有生效");
            1
        }
        Err(message) => {
            file.emit("error", &format!("自动重新注入失败：{message}"));
            1
        }
    }
}

pub fn run() {
    #[cfg(target_os = "linux")]
    if let Some(code) = linux::helper() {
        std::process::exit(code);
    }
    #[cfg(target_os = "windows")]
    if let Some(code) = run_cli() {
        std::process::exit(code);
    }

    let root = settings::init();
    // Keep the installer window's own cache on the drive the installer runs
    // from. WebView2 reads this variable when no folder is configured, which
    // is Tauri's default.
    #[cfg(target_os = "windows")]
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", root.join("webview-data"));
    #[cfg(not(target_os = "windows"))]
    let _ = root;
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_status,
            set_enabled,
            plugin_home::get_plugin_home,
            plugin_home::choose_plugin_home,
            plugin_home::reset_plugin_home,
            plugin_home::open_plugin_home,
            proxy::get_proxy,
            proxy::set_proxy,
            #[cfg(target_os = "macos")]
            macos::reveal_installation,
            #[cfg(target_os = "macos")]
            claude_mode::get_claude_mode,
            #[cfg(target_os = "macos")]
            claude_mode::set_claude_mode,
            #[cfg(target_os = "macos")]
            drawer::set_drawer
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
