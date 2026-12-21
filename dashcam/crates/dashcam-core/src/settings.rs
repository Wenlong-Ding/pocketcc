use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn default_port() -> u16 {
    7391
}
fn default_log_max_seg_mb() -> u32 {
    32
}
fn default_auto_receive() -> bool {
    true
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_port")]
    pub port: u16,
    #[serde(default)]
    pub out_dir: String,
    #[serde(default = "default_log_max_seg_mb")]
    pub log_max_seg_mb: u32,
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_auto_receive")]
    pub auto_receive: bool,
    #[serde(default)]
    pub update_dismissed: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            port: default_port(),
            out_dir: String::new(),
            log_max_seg_mb: default_log_max_seg_mb(),
            auto_start: false,
            auto_receive: true,
            update_dismissed: String::new(),
        }
    }
}

impl Settings {
    pub fn normalize(&mut self) {
        if !(1024..=65535).contains(&self.port) {
            self.port = default_port();
        }
        self.out_dir = self.out_dir.trim().to_string();
        if !(1..=1024).contains(&self.log_max_seg_mb) {
            self.log_max_seg_mb = default_log_max_seg_mb();
        }
        self.update_dismissed = self.update_dismissed.trim().to_string();
    }

    pub fn load(path: &Path) -> Settings {
        let mut settings = match fs::read_to_string(path) {
            Ok(text) => match serde_json::from_str::<Settings>(&text) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("[dashcam] 配置文件解析失败，使用默认值：{} ({e})", path.display());
                    Settings::default()
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
            Err(e) => {
                eprintln!("[dashcam] 读取配置失败，使用默认值：{} ({e})", path.display());
                Settings::default()
            }
        };
        settings.normalize();
        settings
    }

    pub fn save(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("创建配置目录失败 {}: {e}", parent.display()))?;
        }
        let mut normalized = self.clone();
        normalized.normalize();
        let text = serde_json::to_string_pretty(&normalized)
            .map_err(|e| format!("序列化配置失败: {e}"))?;
        let tmp = path.with_file_name(format!(
            "{}.tmp",
            path.file_name().and_then(|s| s.to_str()).unwrap_or("config.json")
        ));
        fs::write(&tmp, format!("{text}\n"))
            .map_err(|e| format!("写入配置失败 {}: {e}", tmp.display()))?;
        if let Err(e) = fs::rename(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("保存配置失败 {}: {e}", path.display()));
        }
        Ok(())
    }
}

#[derive(Clone, Debug)]
pub struct Paths {
    pub config_path: PathBuf,
    pub config_dir: PathBuf,
    pub data_dir: PathBuf,
    pub default_out_dir: PathBuf,
    pub update_dir: PathBuf,
    pub green: bool,
}

fn home_dir() -> Option<PathBuf> {
    env::var_os("HOME")
        .filter(|s| !s.is_empty())
        .or_else(|| env::var_os("USERPROFILE").filter(|s| !s.is_empty()))
        .map(PathBuf::from)
}

fn abs_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

fn dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".dashcam-write-test-{}", std::process::id()));
    match fs::OpenOptions::new().write(true).create_new(true).open(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => true,
        Err(_) => false,
    }
}

fn normalized_path(path: &Path) -> String {
    let absolute = abs_path(path);
    let mut suffix: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = absolute.as_path();
    let mut resolved: Option<PathBuf> = None;
    loop {
        if let Ok(mut base) = fs::canonicalize(cursor) {
            for part in suffix.drain(..).rev() {
                base.push(part);
            }
            resolved = Some(base);
            break;
        }
        let Some(name) = cursor.file_name() else {
            break;
        };
        suffix.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            break;
        };
        if parent == cursor {
            break;
        }
        cursor = parent;
    }
    let raw = resolved
        .unwrap_or(absolute)
        .to_string_lossy()
        .into_owned();
    let raw = if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    };
    let text = raw.replace('\\', "/").trim_end_matches('/').to_string();
    if cfg!(target_os = "windows") {
        text.to_lowercase()
    } else {
        text
    }
}

fn temp_dirs() -> Vec<PathBuf> {
    let mut dirs = vec![env::temp_dir()];
    for key in ["TEMP", "TMP", "TMPDIR"] {
        if let Some(v) = env::var_os(key).filter(|s| !s.is_empty()) {
            dirs.push(PathBuf::from(v));
        }
    }
    if cfg!(target_os = "windows") {
        if let Some(local) = env::var_os("LOCALAPPDATA").filter(|s| !s.is_empty()) {
            dirs.push(PathBuf::from(local).join("Temp"));
        }
    } else {
        for p in ["/tmp", "/var/tmp", "/private/tmp"] {
            dirs.push(PathBuf::from(p));
        }
    }
    dirs
}

fn is_under_any_dir(dir: &Path, roots: &[PathBuf]) -> bool {
    let dir_norm = normalized_path(dir);
    roots.iter().any(|root| {
        let root_norm = normalized_path(root);
        !root_norm.is_empty()
            && (dir_norm == root_norm || dir_norm.starts_with(&format!("{root_norm}/")))
    })
}

/// 从 zip 预览直接双击 exe 时，Windows 会把文件解到系统临时目录运行；
/// 这类瞬态目录不能当绿色目录，否则配置与数据会随临时目录一起被清理。
fn is_temp_dir(dir: &Path) -> bool {
    is_under_any_dir(dir, &temp_dirs())
}

fn platform_data_dirs() -> (PathBuf, PathBuf) {
    if cfg!(target_os = "macos") {
        let base = home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join("Library/Application Support/PocketCC/Dashcam");
        return (base.clone(), base);
    }
    if cfg!(target_os = "windows") {
        let appdata = env::var_os("APPDATA")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .or_else(|| home_dir().map(|h| h.join("AppData/Roaming")))
            .unwrap_or_else(|| PathBuf::from("."));
        let local = env::var_os("LOCALAPPDATA")
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| appdata.clone());
        return (
            appdata.join("PocketCC").join("Dashcam"),
            local.join("PocketCC").join("Dashcam"),
        );
    }
    let home = home_dir().unwrap_or_else(|| PathBuf::from("."));
    let cfg_base = env::var_os("XDG_CONFIG_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"));
    let data_base = env::var_os("XDG_DATA_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".local/share"));
    (
        cfg_base.join("pocketcc").join("dashcam"),
        data_base.join("pocketcc").join("dashcam"),
    )
}

fn make_paths(config_path: PathBuf, config_dir: PathBuf, data_dir: PathBuf, green: bool) -> Paths {
    let default_out_dir = if green {
        config_path
            .parent()
            .map(|p| p.join("store"))
            .unwrap_or_else(|| data_dir.join("store"))
    } else {
        data_dir.join("store")
    };
    Paths {
        config_path,
        update_dir: data_dir.join(".dashcam-update"),
        config_dir,
        data_dir,
        default_out_dir,
        green,
    }
}

/// 配置路径解析：显式覆盖 > DASHCAM_CONFIG > 绿色版（可写的程序目录，临时目录除外）> 系统用户目录。
pub fn resolve_paths(override_path: Option<&Path>) -> Result<Paths, String> {
    let env_override = env::var_os("DASHCAM_CONFIG")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    if let Some(p) = override_path.map(PathBuf::from).or(env_override) {
        let config_path = abs_path(&p);
        let config_dir = config_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let (_, data_dir) = platform_data_dirs();
        return Ok(make_paths(config_path, config_dir, data_dir, false));
    }

    let (cfg_dir, data_dir) = platform_data_dirs();
    if cfg!(target_os = "macos") {
        let config_path = cfg_dir.join("config.json");
        return Ok(make_paths(config_path, cfg_dir, data_dir, false));
    }

    if let Ok(exe) = env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let config_path = exe_dir.join("config.json");
            if is_temp_dir(exe_dir) {
                eprintln!(
                    "[dashcam] 检测到从临时目录运行（{}），跳过绿色模式，改用系统用户目录",
                    exe_dir.display()
                );
            } else if config_path.exists() || dir_writable(exe_dir) {
                return Ok(make_paths(
                    config_path,
                    exe_dir.to_path_buf(),
                    exe_dir.to_path_buf(),
                    true,
                ));
            }
        }
    }
    let config_path = cfg_dir.join("config.json");
    Ok(make_paths(config_path, cfg_dir, data_dir, false))
}

pub fn expand_home(raw: &str) -> PathBuf {
    let s = raw.trim();
    if s == "~" {
        return home_dir().unwrap_or_else(|| PathBuf::from("~"));
    }
    if let Some(rest) = s.strip_prefix("~/").or_else(|| s.strip_prefix("~\\")) {
        if let Some(home) = home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(s)
}

impl Paths {
    /// 生效数据目录：配置 outDir > 默认目录；相对路径相对配置文件所在目录。
    pub fn effective_out_dir(&self, settings: &Settings) -> PathBuf {
        let raw = settings.out_dir.trim();
        if raw.is_empty() {
            return self.default_out_dir.clone();
        }
        let expanded = expand_home(raw);
        if expanded.is_absolute() {
            expanded
        } else {
            self.config_dir.join(expanded)
        }
    }

    pub fn load_settings(&self) -> Settings {
        Settings::load(&self.config_path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn temp_child_is_under_root_with_component_boundary() {
        let roots = vec![PathBuf::from("C:/Users/demo/AppData/Local/Temp")];
        assert!(is_under_any_dir(
            Path::new("C:/Users/demo/AppData/Local/Temp/d21e.zip.28c"),
            &roots
        ));
        assert!(is_under_any_dir(
            Path::new("C:/Users/demo/AppData/Local/Temp"),
            &roots
        ));
        assert!(!is_under_any_dir(
            Path::new("C:/Users/demo/AppData/Local/Temperature/dashcam"),
            &roots
        ));
        assert!(!is_under_any_dir(
            Path::new("C:/Users/demo/AppData/Local/PocketCC/Dashcam"),
            &roots
        ));
    }

    #[test]
    fn env_temp_dir_is_recognized_as_temp() {
        assert!(is_temp_dir(&env::temp_dir().join("dashcam-probe")));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_temp_match_ignores_case() {
        let roots = vec![PathBuf::from("C:/Users/DEMO/AppData/Local/Temp")];
        assert!(is_under_any_dir(
            Path::new("c:/users/demo/appdata/local/temp/zip.28c"),
            &roots
        ));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn unix_tmp_is_recognized_as_temp() {
        let roots = vec![PathBuf::from("/tmp")];
        assert!(is_under_any_dir(Path::new("/tmp/zip.28c/dashcam"), &roots));
        assert!(!is_under_any_dir(Path::new("/opt/dashcam"), &roots));
    }
}
