//! Settings shared with the loader. Keep the location in sync with `loader/settings.cjs`.
use serde_json::{Map, Value};
#[cfg(target_os = "windows")]
use std::path::{Component, Prefix};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
};
use tauri::AppHandle;

pub(super) const ROOT_NAME: &str = "LiteLoaderCC";

pub(super) fn env_path(name: &str) -> Option<PathBuf> {
    env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn home_dir() -> PathBuf {
    env::var_os("USERPROFILE")
        .or_else(|| env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

/// The fallback location, as it has always been: next to the user's other data.
pub(super) fn default_root() -> PathBuf {
    if cfg!(target_os = "macos") {
        home_dir().join("Library/Application Support").join(ROOT_NAME)
    } else if cfg!(target_os = "linux") {
        env_path("XDG_CONFIG_HOME")
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home_dir().join(".config"))
            .join(ROOT_NAME)
    } else {
        env_path("APPDATA")
            .unwrap_or_else(|| home_dir().join("AppData").join("Roaming"))
            .join(ROOT_NAME)
    }
}

/// Windows PowerShell 5.1 does not accept verbatim (`\\?\`) paths, and
/// `current_exe` returns them. The root is handed to the helper script and
/// stored as plain text, so it is kept free of the prefix.
#[cfg(target_os = "windows")]
pub(super) fn strip_verbatim(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    drop(text);
    path
}

#[cfg(not(target_os = "windows"))]
fn strip_verbatim(path: PathBuf) -> PathBuf {
    path
}

/// The drive letter of a path, if it has one (`\\?\C:\…` included). UNC paths
/// and bare paths have none.
#[cfg(target_os = "windows")]
fn drive_letter(path: &Path) -> Option<char> {
    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => Some(char::from(letter)),
            _ => None,
        },
        _ => None,
    }
}

/// `<exe dir>\LiteLoaderCC` when the installer does not sit on the system drive
/// (`C:` by default) and the folder is there or can be created. This is what
/// makes the tool portable: running it from another drive keeps every file on
/// that drive. Anything else stays in the default location.
#[cfg(target_os = "windows")]
fn portable_root(exe: Option<&Path>, system_drive: Option<char>) -> Option<PathBuf> {
    let dir = exe?.parent()?.to_path_buf();
    let off_system = match (drive_letter(&dir), system_drive) {
        // No drive letter (UNC share, unknown): treat as portable.
        (None, _) | (_, None) => true,
        (Some(drive), Some(system)) => !drive.eq_ignore_ascii_case(&system),
    };
    if !off_system {
        return None;
    }
    let root = dir.join(ROOT_NAME);
    (root.is_dir() || fs::create_dir_all(&root).is_ok()).then_some(root)
}

/// Only Windows runs the installer from a portable folder.
#[cfg(not(target_os = "windows"))]
fn portable_root(_exe: Option<&Path>, _system_drive: Option<char>) -> Option<PathBuf> {
    None
}

/// The pure heart of [`resolve_root`], so tests can pass their own inputs.
/// First match wins: an explicit `LITELOADERCC_HOME`, the portable folder next
/// to the installer, a folder left by an older install, then the default.
fn decide_root(
    from_env: Option<PathBuf>,
    portable: Option<PathBuf>,
    legacy: Option<PathBuf>,
    default: PathBuf,
) -> PathBuf {
    from_env.or(portable).or(legacy).unwrap_or(default)
}

/// Where the installer and the loader keep their data (settings, plugins,
/// logs, backups, temporary files).
pub(crate) fn resolve_root() -> PathBuf {
    let default = default_root();
    // Keeps the data of an older install that stored everything in %APPDATA%.
    let legacy = default.is_dir().then(|| default.clone());
    let exe = std::env::current_exe().ok().map(strip_verbatim);
    let system_drive = env::var_os("SystemDrive").and_then(|value| value.to_str()?.chars().next());
    decide_root(
        env_path("LITELOADERCC_HOME").map(strip_verbatim),
        portable_root(exe.as_deref(), system_drive),
        legacy,
        default,
    )
}

/// Copies a directory tree. A file that cannot be copied is reported and
/// skipped, so the rest still arrives.
fn copy_dir(from: &Path, to: &Path) {
    if fs::create_dir_all(to).is_err() {
        return;
    }
    let Ok(entries) = fs::read_dir(from) else {
        return;
    };
    for entry in entries.flatten() {
        let target = to.join(entry.file_name());
        let result = if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            copy_dir(&entry.path(), &target);
            Ok(())
        } else {
            fs::copy(entry.path(), &target).map(|_| ())
        };
        if let Err(e) = result {
            eprintln!("无法复制 {} {e}", entry.path().display());
        }
    }
}

/// Brings the user's settings and plugins from `legacy` over to a fresh `root`.
/// Backups stay behind: they are large, bound to a Claude version, and the
/// installer script still finds them in the old place when it needs one.
fn migrate_from(legacy: &Path, root: &Path) {
    let settings = legacy.join("settings.json");
    if !settings.is_file() || root.join("settings.json").exists() {
        return;
    }
    if let Err(e) = fs::create_dir_all(root).and_then(|_| fs::copy(&settings, root.join("settings.json"))) {
        eprintln!("无法迁移旧设置 {e}");
        return;
    }
    let plugins = legacy.join("plugins");
    if !root.join("plugins").exists() && plugins.is_dir() {
        copy_dir(&plugins, &root.join("plugins"));
    }
}

/// Resolves the data root and applies the one-time migration. Called once at
/// startup, before anything reads or writes inside the root.
pub(crate) fn init() -> PathBuf {
    let root = resolve_root();
    migrate_from(&default_root(), &root);
    root
}

pub(super) fn data_root(_app: &AppHandle) -> Result<PathBuf, String> {
    Ok(resolve_root())
}

pub(super) fn load(root: &Path) -> Result<Map<String, Value>, String> {
    match fs::read_to_string(root.join("settings.json")) {
        Ok(text) => serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("设置文件无法解析，{e}")),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Map::new()),
        Err(e) => Err(format!("无法读取设置，{e}")),
    }
}

/// Saves or removes one setting. The others are kept.
pub(super) fn save(root: &Path, key: &str, value: Option<&str>) -> Result<(), String> {
    let mut settings = load(root)?;
    match value {
        Some(value) => {
            settings.insert(key.into(), value.into());
        }
        None => {
            settings.remove(key);
        }
    }
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    let temp = root.join("settings.json.tmp");
    fs::create_dir_all(root)
        .and_then(|_| fs::write(&temp, text + "\n"))
        .and_then(|_| fs::rename(&temp, root.join("settings.json")))
        .map_err(|e| format!("无法保存设置，{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    fn temp_root(name: &str) -> PathBuf {
        let root = env::temp_dir().join(format!("llcc-settings-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        root
    }

    #[test]
    fn decides_by_first_match() {
        let default = PathBuf::from("C:\\Users\\x\\AppData\\Roaming\\LiteLoaderCC");
        let portable = PathBuf::from("G:\\Tools\\LiteLoaderCC");
        let legacy = PathBuf::from("D:\\Old\\LiteLoaderCC");
        // An explicitly set home wins over everything, the portable folder beats the default.
        assert_eq!(
            decide_root(Some("X".into()), Some(portable.clone()), Some(legacy.clone()), default.clone()),
            PathBuf::from("X")
        );
        assert_eq!(decide_root(None, Some(portable.clone()), Some(legacy.clone()), default.clone()), portable);
        // A folder from an older install is reused when nothing else applies.
        assert_eq!(decide_root(None, None, Some(legacy.clone()), default.clone()), legacy);
        assert_eq!(decide_root(None, None, None, default.clone()), default);
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn strips_verbatim_prefixes() {
        assert_eq!(strip_verbatim(r"\\?\G:\Tools\installer.exe".into()), PathBuf::from(r"G:\Tools\installer.exe"));
        assert_eq!(strip_verbatim(r"\\?\UNC\server\share\a".into()), PathBuf::from(r"\\server\share\a"));
        assert_eq!(strip_verbatim(r"G:\Tools".into()), PathBuf::from(r"G:\Tools"));
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn drive_letters_include_verbatim_paths() {
        assert_eq!(drive_letter(Path::new(r"G:\Tools")), Some('G'));
        // Verbatim prefixes report the drive letter in upper case.
        assert_eq!(drive_letter(Path::new(r"\\?\g:\Tools")), Some('G'));
        assert_eq!(drive_letter(Path::new(r"\\server\share")), None);
        assert_eq!(drive_letter(Path::new("relative/installer.exe")), None);
    }

    #[test]
    #[cfg(target_os = "windows")]
    fn portable_folder_is_next_to_the_exe_off_the_system_drive() {
        let temp = env::temp_dir();
        let temp_drive = drive_letter(&temp).unwrap();
        let exe = temp.join("llcc-portable-xyz").join("installer.exe");

        // A different "system drive" makes this a portable place; the folder is created.
        let root = portable_root(Some(&exe), Some('Q')).unwrap();
        assert_eq!(root, exe.parent().unwrap().join(ROOT_NAME));
        assert!(root.is_dir());
        fs::remove_dir_all(root.parent().unwrap()).unwrap();

        // On the system drive the data stays in the default location, and
        // nothing is created next to the installer.
        assert_eq!(portable_root(Some(&exe), Some(temp_drive)), None);
        assert!(!exe.parent().unwrap().exists());

        // An exe that cannot have a folder next to it falls back instead of failing…
        let blocker = temp.join("llcc-portable-blocker-xyz");
        fs::write(&blocker, b"file").unwrap();
        assert_eq!(portable_root(Some(&blocker.join("installer.exe")), Some('Q')), None);
        fs::remove_file(&blocker).unwrap();
        // …as does an unknown exe.
        assert_eq!(portable_root(None, Some('Q')), None);
    }

    #[test]
    fn saves_one_setting_and_keeps_the_others() {
        let root = temp_root("roundtrip");
        save(&root, "a", Some("1")).unwrap();
        save(&root, "b", Some("2")).unwrap();
        let settings = load(&root).unwrap();
        assert_eq!((settings["a"].as_str(), settings["b"].as_str()), (Some("1"), Some("2")));

        save(&root, "a", None).unwrap();
        let settings = load(&root).unwrap();
        assert!(!settings.contains_key("a"));
        assert_eq!(settings["b"], "2");
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn broken_settings_fail_to_save_without_being_overwritten() {
        let root = temp_root("broken");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("settings.json"), "{oops").unwrap();
        assert!(load(&root).is_err());
        assert!(save(&root, "x", None).is_err());
        assert_eq!(fs::read_to_string(root.join("settings.json")).unwrap(), "{oops");
        // A missing file counts as empty settings.
        fs::remove_dir_all(&root).unwrap();
        assert_eq!(load(&root).unwrap().len(), 0);
    }

    #[test]
    fn migration_copies_settings_and_plugins_once() {
        let legacy = temp_root("migrate-legacy");
        let root = temp_root("migrate-root");
        fs::create_dir_all(legacy.join("plugins/我的插件")).unwrap();
        fs::write(legacy.join("settings.json"), "{\n  \"pluginHome\": null\n}\n").unwrap();
        fs::write(legacy.join("plugins/我的插件/plugin.json"), "{}").unwrap();
        fs::write(legacy.join("plugins/plugin-host.json"), "{}").unwrap();
        fs::create_dir_all(legacy.join("backup/20.1")).unwrap(); // stays behind

        migrate_from(&legacy, &root);
        assert_eq!(
            fs::read_to_string(root.join("settings.json")).unwrap(),
            "{\n  \"pluginHome\": null\n}\n"
        );
        assert!(root.join("plugins/我的插件/plugin.json").is_file());
        assert!(root.join("plugins/plugin-host.json").is_file());
        assert!(!root.join("backup").exists());

        // A second run changes nothing, and edited files are not overwritten.
        fs::write(root.join("plugins/plugin-host.json"), "{2}").unwrap();
        fs::write(legacy.join("settings.json"), "{}").unwrap();
        migrate_from(&legacy, &root);
        assert_eq!(fs::read_to_string(root.join("settings.json")).unwrap(), "{\n  \"pluginHome\": null\n}\n");
        assert_eq!(fs::read_to_string(root.join("plugins/plugin-host.json")).unwrap(), "{2}");
        assert_eq!(fs::read_to_string(legacy.join("settings.json")).unwrap(), "{}");
        fs::remove_dir_all(legacy).unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn migration_needs_an_existing_legacy_root_with_settings() {
        // Without the old folder nothing happens…
        let root = temp_root("migrate-fresh");
        fs::create_dir_all(&root).unwrap();
        migrate_from(&temp_root("migrate-none"), &root);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        // …nor without a settings file in it.
        let legacy = temp_root("migrate-empty");
        fs::create_dir_all(&legacy.join("plugins")).unwrap();
        fs::write(legacy.join("plugins/plugin.json"), "{}").unwrap();
        migrate_from(&legacy, &root);
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        // A folder is never copied onto itself.
        let same = temp_root("migrate-same");
        fs::create_dir_all(same.join("plugins")).unwrap();
        fs::write(same.join("settings.json"), "{}").unwrap();
        migrate_from(&same, &same);
        assert_eq!(fs::read_to_string(same.join("settings.json")).unwrap(), "{}");
        for path in [root, legacy, same] {
            fs::remove_dir_all(path).unwrap();
        }
    }
}
