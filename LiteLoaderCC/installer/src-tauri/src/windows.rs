use super::{asar, settings, settings::strip_verbatim, Action, LogSink, Status};
use std::{
    fs,
    io::{self, BufRead, BufReader, Read},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{self, Command, Stdio},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub(super) const MODE: &str = "inPlace";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Details {
    pub backup_ready: bool,
    pub elevated: bool,
    pub installed_sha256: Option<String>,
    /// This installer has a different loader than the modified app.
    #[serde(default)]
    pub loader_outdated: bool,
    /// Claude is running from this installation, so its files cannot be replaced now.
    #[serde(default)]
    pub claude_running: bool,
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const SCRIPT_NAME: &str = "liteloadercc-installer.ps1";
const SCRIPT_ENV: &str = "LITELOADERCC_SCRIPT";
const DEV_RESOURCES: &str = "W:/data/GithubProjects/LiteloaderCC/installer/src-tauri/resources";
/// Files in the data root's `tmp` folder older than this are leftovers of a
/// killed process and get removed before a new one is written.
const STALE_TEMP: Duration = Duration::from_secs(24 * 60 * 60);

/// Removes the file on every exit path.
struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Emits an error log and returns the same message for use in `Err`.
fn report_error(sink: &LogSink, message: String) -> String {
    sink.emit("error", &message);
    message
}

fn locate(resource_dir: Option<&Path>, file_name: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();

    if let Some(path) = std::env::var_os(SCRIPT_ENV).filter(|value| !value.is_empty()) {
        candidates.push(PathBuf::from(path));
    }
    if let Some(dir) = resource_dir {
        candidates.push(dir.join("resources").join(file_name));
        candidates.push(dir.join(file_name));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources").join(file_name));
            candidates.push(dir.join(file_name));
        }
    }
    candidates.push(Path::new(DEV_RESOURCES).join(file_name));

    candidates
        .into_iter()
        .find(|path| path.is_file())
        .map(strip_verbatim)
}

/// A scratch file inside the data root, so even the multi-hundred-megabyte
/// payload stays on the drive the installer runs from.
fn temp_path(root: &Path, extension: &str) -> PathBuf {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or_default();
    root.join("tmp").join(format!(
        "liteloadercc-installer-{}-{millis}.{extension}",
        process::id()
    ))
}

/// Removes leftovers of killed runs from the data root's `tmp` folder.
fn clean_stale_temp(root: &Path) {
    let Ok(entries) = fs::read_dir(root.join("tmp")) else {
        return;
    };
    let cutoff = SystemTime::now() - STALE_TEMP;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.file_name().is_some_and(|name| {
            name.to_string_lossy().starts_with("liteloadercc-installer-")
        }) {
            continue;
        }
        let old = entry.metadata().and_then(|m| m.modified()).is_ok_and(|at| at < cutoff);
        if old {
            let _ = fs::remove_file(path);
        }
    }
}

/// Calls `handle` for each non-blank line as it arrives, tolerating invalid UTF-8.
fn for_each_line<R: Read>(reader: R, mut handle: impl FnMut(&str)) -> io::Result<()> {
    let mut reader = BufReader::new(reader);
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        if reader.read_until(b'\n', &mut buffer)? == 0 {
            return Ok(());
        }
        let text = String::from_utf8_lossy(&buffer);
        let line = text
            .trim_start_matches('\u{feff}')
            .trim_end_matches(['\r', '\n']);
        if !line.trim().is_empty() {
            handle(line);
        }
    }
}

/// Parses `LEVEL|message`; anything else is treated as an info message.
fn parse_line(line: &str) -> (&'static str, &str) {
    if let Some((level, message)) = line.split_once('|') {
        let level = level.trim();
        for known in ["info", "step", "ok", "warn", "error"] {
            if level.eq_ignore_ascii_case(known) {
                return (known, message);
            }
        }
    }
    ("info", line)
}

fn read_status(path: &Path) -> Result<Status, String> {
    let bytes = fs::read(path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            "安装辅助脚本未生成状态文件".to_owned()
        } else {
            format!("读取状态文件失败: {error}")
        }
    })?;
    // Windows PowerShell 5.1 writes a BOM with `-Encoding UTF8`.
    let json = bytes
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(bytes.as_slice());
    serde_json::from_slice(json).map_err(|error| format!("解析状态文件失败: {error}"))
}

/// Reads from the installed archive whether plugins are enabled.
fn inspect(status: &mut Status) -> io::Result<()> {
    status.enabled = false;
    let Some(archive) = installed_archive(status) else {
        return Ok(());
    };
    if let asar::State::Modified { current } = asar::state(&archive)? {
        status.enabled = true;
        status.details.loader_outdated = !current;
    }
    Ok(())
}

pub(super) fn installed_archive(status: &Status) -> Option<PathBuf> {
    status
        .install_path
        .as_ref()
        .map(|path| Path::new(path).join("resources").join("app.asar"))
}

pub(super) fn run(app: &AppHandle, action: Action) -> Result<Status, String> {
    let root = settings::data_root(app)?;
    run_with(&LogSink::app(app), app.path().resource_dir().ok().as_deref(), &root, action)
}

/// `resource_dir` is `None` without a Tauri app (the manual mode), when the
/// script is only looked up next to the executable.
pub(super) fn run_with(
    sink: &LogSink,
    resource_dir: Option<&Path>,
    root: &Path,
    action: Action,
) -> Result<Status, String> {
    if let Err(error) = fs::create_dir_all(root.join("tmp")) {
        return Err(report_error(sink, format!("无法创建临时目录，{error}")));
    }
    let mut status = match action {
        Action::Status => run_script(sink, resource_dir, root, "status", None)?,
        Action::Enable(_) => enable(sink, resource_dir, root)?,
        Action::Disable => run_script(sink, resource_dir, root, "disable", None)?,
    };
    let result = inspect(&mut status);
    if let Err(error) = result {
        sink.emit("warn", &format!("无法读取 app.asar，{error}"));
    } else if let (Action::Status, Some(version)) = (action, &status.version) {
        let state = if status.enabled { "已注入" } else { "未注入" };
        sink.emit("info", &format!("检测到 Claude {version}，当前状态: {state}"));
    }
    Ok(status)
}

/// The backup of the original archive of `version`: in the data root, or where
/// an older installer kept it.
fn original_backup(root: &Path, version: &str) -> PathBuf {
    let name = Path::new("backup").join(version).join("app.asar");
    let current = root.join(&name);
    if current.is_file() {
        current
    } else {
        settings::default_root().join(name)
    }
}

fn enable(sink: &LogSink, resource_dir: Option<&Path>, root: &Path) -> Result<Status, String> {
    clean_stale_temp(root);
    let status = run_script(sink, resource_dir, root, "status", None)?;
    // Without an installation, the script reports the reason.
    let Some(source) = installed_archive(&status) else {
        return run_script(sink, resource_dir, root, "enable", None);
    };
    let payload = TempFile(temp_path(root, "asar"));
    let data_root = root.to_string_lossy().into_owned();
    let build = |original: &Path| asar::build(original, &payload.0, &data_root).map(|_| true);
    let result = asar::state(&source).and_then(|state| match state {
        asar::State::Original => {
            sink.emit("step", "正在用已安装的 Claude 生成 app.asar");
            build(&source)
        }
        // Claude is unchanged, but this installer brings another loader: start
        // again from the backup of the original archive.
        asar::State::Modified { current: false } => {
            let version = status.version.as_deref().unwrap_or_default();
            let backup = original_backup(root, version);
            match asar::state(&backup) {
                Ok(asar::State::Original) => {
                    sink.emit("step", "正在从原版备份生成带新加载器的 app.asar");
                    build(&backup)
                }
                _ => {
                    sink.emit("warn", "加载器需要更新，但找不到这个版本的原版 app.asar 备份；请先恢复原版，再重新注入");
                    Ok(false)
                }
            }
        }
        asar::State::Modified { current: true } => Ok(false),
    });
    match result {
        Ok(true) => run_script(sink, resource_dir, root, "enable", Some(&payload.0)),
        Ok(false) => Ok(status),
        Err(error) => Err(report_error(sink, format!("无法生成 app.asar，{error}"))),
    }
}

/// `payload` is the archive to install, for the action `enable`.
fn run_script(
    sink: &LogSink,
    resource_dir: Option<&Path>,
    root: &Path,
    action: &str,
    payload: Option<&Path>,
) -> Result<Status, String> {
    let script = locate(resource_dir, SCRIPT_NAME)
        .ok_or_else(|| report_error(sink, format!("未找到安装辅助脚本: {SCRIPT_NAME}")))?;

    let status_file = TempFile(temp_path(root, "json"));
    let _ = fs::remove_file(&status_file.0);

    let mut command = Command::new("powershell.exe");
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
        ])
        .arg("-File")
        .arg(&script)
        .args(["-Action", action])
        .arg("-StatusFile")
        .arg(&status_file.0)
        .arg("-DataRoot")
        .arg(root);
    if let Ok(exe) = std::env::current_exe() {
        command.arg("-KeeperExe").arg(strip_verbatim(exe));
    }
    if let Some(payload) = payload {
        command.arg("-PayloadFile").arg(payload);
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|error| report_error(sink, format!("启动 PowerShell 失败: {error}")))?;

    // Drain stderr on its own thread so neither pipe can fill up and deadlock.
    let stderr_thread = child.stderr.take().map(|stderr| {
        let sink = sink.clone();
        thread::spawn(move || {
            // PowerShell puts the useful text first and position details after it.
            let mut first_line = None;
            let result = for_each_line(stderr, |line| {
                sink.emit("warn", line);
                first_line.get_or_insert_with(|| line.to_owned());
            });
            if let Err(error) = result {
                sink.emit("warn", &format!("读取脚本错误输出失败: {error}"));
            }
            first_line
        })
    });

    let mut last_error = None;
    if let Some(stdout) = child.stdout.take() {
        let result = for_each_line(stdout, |line| {
            let (level, message) = parse_line(line);
            sink.emit(level, message);
            if level == "error" {
                last_error = Some(message.to_owned());
            }
        });
        if let Err(error) = result {
            sink.emit("warn", &format!("读取脚本输出失败: {error}"));
        }
    }

    let wait_result = child.wait();
    let stderr_line = stderr_thread.and_then(|handle| handle.join().ok().flatten());
    let exit = wait_result
        .map_err(|error| report_error(sink, format!("等待 PowerShell 退出失败: {error}")))?;

    if exit.success() {
        return read_status(&status_file.0).map_err(|message| report_error(sink, message));
    }

    // An error line from the script has already been logged.
    if let Some(message) = last_error {
        return Err(message);
    }
    let message = stderr_line.unwrap_or_else(|| match exit.code() {
        Some(code) => format!("helper exited with code {code}"),
        None => "helper exited without an exit code".to_owned(),
    });
    Err(report_error(sink, message))
}
