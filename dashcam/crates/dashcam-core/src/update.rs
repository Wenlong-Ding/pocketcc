use base64::Engine;
use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use p256::pkcs8::DecodePublicKey;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

use crate::build_info;
use crate::util::now_ms;

pub const UPDATE_SIG_ALG: &str = build_info::UPDATE_SIG_ALG;
const MANIFEST_MAX_BYTES: usize = 2 * 1024 * 1024;
const EXTRACT_MAX_BYTES: u64 = 512 * 1024 * 1024;
const EXTRACT_MAX_ENTRIES: usize = 20_000;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub channel: String,
    pub target: String,
    pub latest: String,
    pub version: String,
    #[serde(default)]
    pub min: Option<String>,
    pub file: String,
    pub sha256: String,
    pub size: u64,
    pub sig: String,
    pub sig_alg: String,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub versions: Option<Vec<serde_json::Value>>,
}

#[derive(Clone, Debug)]
pub struct BuildContext {
    pub version: String,
    pub channel: String,
    pub target: String,
    pub build_id: String,
}

impl BuildContext {
    pub fn current() -> Self {
        Self {
            version: build_info::VERSION.to_string(),
            channel: build_info::channel().to_string(),
            target: build_info::target(),
            build_id: build_info::build_id().to_string(),
        }
    }

    pub fn identity(&self) -> String {
        build_info::identity_for(&self.channel, &self.version, &self.build_id)
    }

    pub fn updates_enabled(&self, base: &str) -> bool {
        self.channel != "dev" && !base.trim().is_empty()
    }
}

#[derive(Clone, Debug)]
pub enum UpdateDecision {
    Available(Manifest),
    UpToDate { latest: String },
    Unsupported(String),
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionSwap {
    pub target_path: String,
    pub staged_path: String,
    pub backup_path: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePlan {
    pub kind: String,
    pub target_path: String,
    pub launch_path: String,
    pub staged_path: String,
    pub backup_path: String,
    pub pid: u32,
    pub channel: String,
    pub target: String,
    pub identity: String,
    pub version: String,
    pub restart: bool,
    pub created_at: i64,
    #[serde(default)]
    pub companions: Vec<CompanionSwap>,
}

#[derive(Clone, Debug)]
pub struct StagedUpdate {
    pub manifest: Manifest,
    pub plan: UpdatePlan,
    pub plan_path: PathBuf,
    pub staging_dir: PathBuf,
}

pub fn manifest_url(base: &str, channel: &str, target: &str) -> String {
    format!(
        "{}/{}/{}/latest.json",
        base.trim_end_matches('/'),
        channel,
        target
    )
}

pub fn package_url(base: &str, manifest: &Manifest) -> String {
    format!(
        "{}/{}/{}/{}",
        base.trim_end_matches('/'),
        manifest.channel,
        manifest.target,
        manifest.file
    )
}

fn agent(user_agent: &str) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(30))
        .timeout_write(Duration::from_secs(30))
        .user_agent(user_agent)
        .build()
}

pub fn verify_manifest_with_key(manifest: &Manifest, spki_b64: &str) -> Result<(), String> {
    if manifest.sig_alg != UPDATE_SIG_ALG {
        return Err(format!("不支持的签名算法：{}", manifest.sig_alg));
    }
    let der = base64::engine::general_purpose::STANDARD
        .decode(spki_b64.trim())
        .map_err(|e| format!("内置公钥解码失败：{e}"))?;
    let verifying_key =
        VerifyingKey::from_public_key_der(&der).map_err(|e| format!("内置公钥解析失败：{e}"))?;
    let sig_bytes = base64::engine::general_purpose::STANDARD
        .decode(manifest.sig.trim())
        .map_err(|e| format!("更新签名解码失败：{e}"))?;
    let signature =
        Signature::from_slice(&sig_bytes).map_err(|_| "更新签名格式非法".to_string())?;
    let payload = manifest_payload(&manifest.latest, &manifest.sha256);
    verifying_key
        .verify(payload.as_bytes(), &signature)
        .map_err(|_| "更新签名校验失败".to_string())
}

pub fn manifest_payload(identity: &str, sha256: &str) -> String {
    format!("{identity}\n{sha256}")
}

pub fn verify_manifest(manifest: &Manifest) -> Result<(), String> {
    verify_manifest_with_key(manifest, build_info::update_pubkey_spki())
}

fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && name.bytes().all(|b| b >= 0x20 && b != 0x7f)
}

fn sha256_hex_valid(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) && s == s.to_ascii_lowercase()
}

fn validate_manifest_basic(manifest: &Manifest) -> Result<(), String> {
    if !safe_file_name(&manifest.file) {
        return Err("更新清单文件名非法".to_string());
    }
    if !sha256_hex_valid(&manifest.sha256) {
        return Err("更新清单 sha256 非法".to_string());
    }
    if manifest.size == 0 {
        return Err("更新清单包体积非法".to_string());
    }
    if manifest.sig.trim().is_empty() {
        return Err("更新清单缺少签名".to_string());
    }
    if manifest.channel == "release" {
        if manifest.latest != manifest.version {
            return Err("更新清单 latest 与 version 不一致".to_string());
        }
    } else {
        let prefix = format!("{}@", manifest.version);
        if !manifest.latest.starts_with(&prefix) || manifest.latest.len() <= prefix.len() {
            return Err("快照更新清单 latest 缺少构建号".to_string());
        }
    }
    Ok(())
}

pub fn evaluate_decision(ctx: &BuildContext, manifest: &Manifest) -> Result<UpdateDecision, String> {
    validate_manifest_basic(manifest)?;
    if manifest.channel != ctx.channel {
        return Err(format!(
            "更新通道不匹配：当前 {}，清单 {}",
            ctx.channel, manifest.channel
        ));
    }
    if manifest.target != ctx.target {
        return Err(format!(
            "更新架构不匹配：当前 {}，清单 {}",
            ctx.target, manifest.target
        ));
    }
    if ctx.channel == "dev" {
        return Ok(UpdateDecision::Unsupported(
            "当前为本地开发构建，未启用更新通道".to_string(),
        ));
    }
    let remote = semver::Version::parse(&manifest.version)
        .map_err(|e| format!("清单版本号非法：{e}"))?;
    let local =
        semver::Version::parse(&ctx.version).map_err(|e| format!("当前版本号非法：{e}"))?;
    if remote > local {
        return Ok(UpdateDecision::Available(manifest.clone()));
    }
    if remote < local {
        return Ok(UpdateDecision::UpToDate {
            latest: manifest.latest.clone(),
        });
    }
    if ctx.channel == "release" {
        return Ok(UpdateDecision::UpToDate {
            latest: manifest.latest.clone(),
        });
    }
    let current_identity = ctx.identity();
    if manifest.latest == current_identity {
        return Ok(UpdateDecision::UpToDate {
            latest: manifest.latest.clone(),
        });
    }
    let remote_build = manifest
        .latest
        .split_once('@')
        .map(|(_, b)| b)
        .unwrap_or("");
    let current_build = build_info::identity_for(&ctx.channel, &ctx.version, &ctx.build_id);
    let current_build = current_build
        .split_once('@')
        .map(|(_, b)| b.to_string())
        .unwrap_or_default();
    if remote_build > current_build.as_str() {
        Ok(UpdateDecision::Available(manifest.clone()))
    } else {
        Ok(UpdateDecision::UpToDate {
            latest: manifest.latest.clone(),
        })
    }
}

pub fn fetch_manifest(base: &str, channel: &str, target: &str) -> Result<Manifest, String> {
    let url = manifest_url(base, channel, target);
    let response = agent(&build_info::user_agent())
        .get(&url)
        .call()
        .map_err(|e| format!("获取更新清单失败：{e}"))?;
    let mut reader = response.into_reader().take(MANIFEST_MAX_BYTES as u64 + 1);
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取更新清单失败：{e}"))?;
    if buf.len() > MANIFEST_MAX_BYTES {
        return Err("更新清单体积异常".to_string());
    }
    let text = String::from_utf8_lossy(&buf);
    serde_json::from_str::<Manifest>(&text).map_err(|e| format!("解析更新清单失败：{e}"))
}

pub fn check_for_update(ctx: &BuildContext, base: &str) -> Result<UpdateDecision, String> {
    if !ctx.updates_enabled(base) {
        return Ok(UpdateDecision::Unsupported(
            if ctx.channel == "dev" {
                "当前为本地开发构建，未启用更新通道".to_string()
            } else {
                "当前构建未配置更新地址".to_string()
            },
        ));
    }
    let manifest = fetch_manifest(base, &ctx.channel, &ctx.target)?;
    verify_manifest(&manifest)?;
    evaluate_decision(ctx, &manifest)
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("打开文件失败 {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取文件失败 {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn extract_zip(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("打开 zip 失败：{e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("解析 zip 失败：{e}"))?;
    if archive.len() > EXTRACT_MAX_ENTRIES {
        return Err("更新包条目数异常".to_string());
    }
    let mut total = 0u64;
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 zip 条目失败：{e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            return Err("更新包包含非法路径".to_string());
        };
        let out = dest.join(&rel);
        if entry.is_dir() {
            fs::create_dir_all(&out).map_err(|e| format!("创建目录失败：{e}"))?;
            continue;
        }
        if entry.is_symlink() {
            continue;
        }
        total = total.saturating_add(entry.size());
        if total > EXTRACT_MAX_BYTES {
            return Err("更新包解压体积异常".to_string());
        }
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
        }
        let mut out_file = File::create(&out).map_err(|e| format!("写入解压文件失败：{e}"))?;
        io::copy(&mut entry, &mut out_file).map_err(|e| format!("解压失败：{e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = entry.unix_mode().unwrap_or(0o644);
            let perm = if mode & 0o111 != 0 { 0o755 } else { 0o644 };
            let _ = fs::set_permissions(&out, fs::Permissions::from_mode(perm));
        }
    }
    Ok(())
}

fn extract_tar_gz(archive_path: &Path, dest: &Path) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("打开压缩包失败：{e}"))?;
    let decoder = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(decoder);
    let entries = archive
        .entries()
        .map_err(|e| format!("解析 tar.gz 失败：{e}"))?;
    let mut total = 0u64;
    let mut count = 0usize;
    for entry in entries {
        let mut entry = entry.map_err(|e| format!("读取 tar 条目失败：{e}"))?;
        count += 1;
        if count > EXTRACT_MAX_ENTRIES {
            return Err("更新包条目数异常".to_string());
        }
        let etype = entry.header().entry_type();
        if !(etype.is_file() || etype.is_dir()) {
            continue;
        }
        total = total.saturating_add(entry.size());
        if total > EXTRACT_MAX_BYTES {
            return Err("更新包解压体积异常".to_string());
        }
        let unpacked = entry
            .unpack_in(dest)
            .map_err(|e| format!("解压失败：{e}"))?;
        if !unpacked {
            return Err("更新包包含非法路径".to_string());
        }
    }
    Ok(())
}

fn extract_archive(archive_path: &Path, file_name: &str, dest: &Path) -> Result<(), String> {
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".zip") {
        extract_zip(archive_path, dest)
    } else if lower.ends_with(".tar.gz") || lower.ends_with(".tgz") {
        extract_tar_gz(archive_path, dest)
    } else {
        Err(format!("不支持的更新包格式：{file_name}"))
    }
}

#[cfg(target_os = "macos")]
fn find_mac_app_root(exe: &Path) -> Option<PathBuf> {
    for ancestor in exe.ancestors() {
        if let Some(name) = ancestor.file_name().and_then(|s| s.to_str()) {
            if name.ends_with(".app") {
                return Some(ancestor.to_path_buf());
            }
        }
    }
    None
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

struct StageTargets {
    kind: String,
    target: PathBuf,
    launch: PathBuf,
    staged: PathBuf,
    backup: PathBuf,
    companions: Vec<CompanionSwap>,
}

fn find_staged_entry(extract_dir: &Path, name: &str, want_dir: bool) -> Option<PathBuf> {
    let matches = |path: &Path| {
        if want_dir {
            path.is_dir()
        } else {
            path.is_file()
        }
    };
    let direct = extract_dir.join(name);
    if matches(&direct) {
        return Some(direct);
    }
    let mut dirs: Vec<PathBuf> = fs::read_dir(extract_dir)
        .ok()?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    dirs.sort();
    dirs.into_iter()
        .map(|dir| dir.join(name))
        .find(|candidate| matches(candidate))
}

fn cli_companion(content_root: &Path, target_dir: &Path) -> Option<CompanionSwap> {
    let cli_name = if cfg!(windows) {
        "pocketcc-dashcam-cli.exe"
    } else {
        "pocketcc-dashcam-cli"
    };
    let staged = content_root.join(cli_name);
    if !staged.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staged, fs::Permissions::from_mode(0o755));
    }
    let target = target_dir.join(cli_name);
    Some(CompanionSwap {
        backup_path: append_suffix(&target, ".old").to_string_lossy().to_string(),
        target_path: target.to_string_lossy().to_string(),
        staged_path: staged.to_string_lossy().to_string(),
    })
}

fn resolve_stage_targets(extract_dir: &Path) -> Result<StageTargets, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位当前可执行文件：{e}"))?;
    #[cfg(target_os = "macos")]
    if let Some(app_root) = find_mac_app_root(&exe) {
        let app_name = app_root
            .file_name()
            .ok_or_else(|| "无法识别应用包名".to_string())?
            .to_string_lossy()
            .to_string();
        let staged = find_staged_entry(extract_dir, &app_name, true)
            .ok_or_else(|| format!("更新包缺少应用包：{app_name}"))?;
        let rel = exe
            .strip_prefix(&app_root)
            .map_err(|_| "无法计算应用内可执行文件路径".to_string())?
            .to_path_buf();
        let launch = app_root.join(rel);
        let backup = append_suffix(&app_root, ".old");
        let companions = app_root
            .parent()
            .zip(staged.parent())
            .and_then(|(target_dir, content_root)| cli_companion(content_root, target_dir))
            .into_iter()
            .collect();
        return Ok(StageTargets {
            kind: "macos-app".to_string(),
            target: app_root,
            launch,
            staged,
            backup,
            companions,
        });
    }
    let file_name = exe
        .file_name()
        .ok_or_else(|| "无法识别当前可执行文件名".to_string())?
        .to_string_lossy()
        .to_string();
    let staged = find_staged_entry(extract_dir, &file_name, false)
        .ok_or_else(|| format!("更新包缺少可执行文件：{file_name}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&staged, fs::Permissions::from_mode(0o755));
    }
    let backup = append_suffix(&exe, ".old");
    let launch = exe.clone();
    let companions = exe
        .parent()
        .zip(staged.parent())
        .and_then(|(target_dir, content_root)| cli_companion(content_root, target_dir))
        .into_iter()
        .collect();
    Ok(StageTargets {
        kind: "exe".to_string(),
        target: exe,
        launch,
        staged,
        backup,
        companions,
    })
}

fn download_and_verify(
    manifest: &Manifest,
    url: &str,
    archive_path: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<(), String> {
    let response = agent(&build_info::user_agent())
        .get(url)
        .call()
        .map_err(|e| format!("下载更新包失败：{e}"))?;
    let mut reader = response.into_reader();
    let mut file =
        File::create(archive_path).map_err(|e| format!("创建更新包文件失败：{e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded = 0u64;
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("下载更新包中断：{e}"))?;
        if n == 0 {
            break;
        }
        downloaded = downloaded.saturating_add(n as u64);
        if downloaded > manifest.size {
            return Err("更新包体积超出清单大小".to_string());
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n])
            .map_err(|e| format!("写入更新包失败：{e}"))?;
        progress(downloaded, manifest.size);
    }
    drop(file);
    if downloaded != manifest.size {
        return Err(format!(
            "更新包大小不符：期望 {}，实际 {}",
            manifest.size, downloaded
        ));
    }
    let digest = hex::encode(hasher.finalize());
    if digest != manifest.sha256 {
        return Err("更新包 sha256 校验失败".to_string());
    }
    Ok(())
}

pub fn stage_update(
    ctx: &BuildContext,
    manifest: &Manifest,
    base: &str,
    staging_root: &Path,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<StagedUpdate, String> {
    stage_update_with_key(
        ctx,
        manifest,
        base,
        staging_root,
        build_info::update_pubkey_spki(),
        progress,
    )
}

pub fn stage_update_with_key(
    ctx: &BuildContext,
    manifest: &Manifest,
    base: &str,
    staging_root: &Path,
    spki_b64: &str,
    progress: &mut dyn FnMut(u64, u64),
) -> Result<StagedUpdate, String> {
    verify_manifest_with_key(manifest, spki_b64)?;
    match evaluate_decision(ctx, manifest)? {
        UpdateDecision::Available(_) => {}
        UpdateDecision::UpToDate { .. } => return Err("当前已是最新版本".to_string()),
        UpdateDecision::Unsupported(reason) => return Err(reason),
    }
    fs::create_dir_all(staging_root).map_err(|e| format!("创建更新目录失败：{e}"))?;
    let stage_dir = staging_root.join("stage");
    if stage_dir.exists() {
        let _ = fs::remove_dir_all(&stage_dir);
    }
    fs::create_dir_all(&stage_dir).map_err(|e| format!("创建更新目录失败：{e}"))?;
    let archive_path = stage_dir.join(&manifest.file);
    let url = package_url(base, manifest);
    download_and_verify(manifest, &url, &archive_path, progress)?;
    let extract_dir = stage_dir.join("extract");
    fs::create_dir_all(&extract_dir).map_err(|e| format!("创建解压目录失败：{e}"))?;
    extract_archive(&archive_path, &manifest.file, &extract_dir)?;
    let targets = resolve_stage_targets(&extract_dir)?;
    let plan = UpdatePlan {
        kind: targets.kind,
        target_path: targets.target.to_string_lossy().to_string(),
        launch_path: targets.launch.to_string_lossy().to_string(),
        staged_path: targets.staged.to_string_lossy().to_string(),
        backup_path: targets.backup.to_string_lossy().to_string(),
        pid: std::process::id(),
        channel: manifest.channel.clone(),
        target: manifest.target.clone(),
        identity: manifest.latest.clone(),
        version: manifest.version.clone(),
        restart: false,
        created_at: now_ms(),
        companions: targets.companions,
    };
    let plan_path = staging_root.join("plan.json");
    write_plan(&plan_path, &plan)?;
    Ok(StagedUpdate {
        manifest: manifest.clone(),
        plan,
        plan_path,
        staging_dir: stage_dir,
    })
}

pub fn write_plan(path: &Path, plan: &UpdatePlan) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建更新目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(plan).map_err(|e| format!("序列化更新计划失败：{e}"))?;
    fs::write(path, format!("{text}\n")).map_err(|e| format!("写入更新计划失败：{e}"))
}

pub fn read_plan(path: &Path) -> Result<UpdatePlan, String> {
    let text = fs::read_to_string(path).map_err(|e| format!("读取更新计划失败：{e}"))?;
    serde_json::from_str::<UpdatePlan>(&text).map_err(|e| format!("解析更新计划失败：{e}"))
}

pub fn read_ready_update(update_dir: &Path) -> Option<UpdatePlan> {
    let plan_path = update_dir.join("plan.json");
    let plan = read_plan(&plan_path).ok()?;
    if plan.identity == build_info::current_identity() {
        return None;
    }
    if !Path::new(&plan.staged_path).exists() || !Path::new(&plan.target_path).exists() {
        return None;
    }
    for c in &plan.companions {
        if !Path::new(&c.staged_path).exists() {
            return None;
        }
    }
    Some(plan)
}

pub fn cleanup_if_applied(update_dir: &Path) {
    let plan_path = update_dir.join("plan.json");
    if let Ok(plan) = read_plan(&plan_path) {
        if plan.identity == build_info::current_identity() {
            let _ = fs::remove_dir_all(update_dir);
        }
    }
}

pub fn spawn_apply_helper(plan_path: &Path, restart: bool) -> Result<(), String> {
    let mut plan = read_plan(plan_path)?;
    plan.pid = std::process::id();
    plan.restart = restart;
    write_plan(plan_path, &plan)?;
    let update_dir = plan_path
        .parent()
        .ok_or_else(|| "更新计划路径非法".to_string())?;
    let exe = std::env::current_exe().map_err(|e| format!("无法定位当前可执行文件：{e}"))?;
    let helper = update_dir.join(if cfg!(windows) {
        "updater.exe"
    } else {
        "updater"
    });
    if helper.exists() {
        let _ = fs::remove_file(&helper);
    }
    fs::copy(&exe, &helper).map_err(|e| format!("复制更新助手失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&helper, fs::Permissions::from_mode(0o755));
    }
    let mut cmd = Command::new(&helper);
    cmd.arg("--apply-update")
        .arg(plan_path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    cmd.spawn().map_err(|e| format!("启动更新助手失败：{e}"))?;
    Ok(())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let meta = fs::symlink_metadata(&src_path)?;
        if meta.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if meta.is_file() {
            fs::copy(&src_path, &dst_path)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let mode = meta.permissions().mode();
                let _ = fs::set_permissions(&dst_path, fs::Permissions::from_mode(mode));
            }
        }
    }
    Ok(())
}

fn remove_existing(path: &Path) -> io::Result<()> {
    if !path.exists() {
        return Ok(());
    }
    if path.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

fn swap_single(is_dir: bool, staged: &Path, target: &Path, backup: &Path) -> Result<(), String> {
    if !staged.exists() {
        return Err(format!("已下载的更新文件不存在：{}", staged.display()));
    }
    remove_existing(backup).map_err(|e| format!("清理旧备份失败：{e}"))?;
    let had_target = target.exists();
    if had_target {
        fs::rename(target, backup).map_err(|e| format!("备份旧版本失败：{e}"))?;
    }
    let place = if is_dir {
        fs::rename(staged, target).or_else(|_| copy_dir_recursive(staged, target))
    } else {
        fs::rename(staged, target).or_else(|_| {
            let parent = target
                .parent()
                .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "目标路径无父目录"))?;
            let tmp = parent.join(format!(".dashcam-new-{}", std::process::id()));
            let _ = fs::remove_file(&tmp);
            fs::copy(staged, &tmp).and_then(|_| fs::rename(&tmp, target))
        })
    };
    if let Err(e) = place {
        if had_target && backup.exists() {
            let _ = fs::rename(backup, target);
        }
        return Err(format!("替换可执行文件失败：{e}"));
    }
    Ok(())
}

fn rollback_single(target: &Path, backup: &Path) {
    let _ = remove_existing(target);
    if backup.exists() {
        let _ = fs::rename(backup, target);
    }
}

fn swap_paths(plan: &UpdatePlan) -> Result<(), String> {
    let target = PathBuf::from(&plan.target_path);
    let staged = PathBuf::from(&plan.staged_path);
    let backup = PathBuf::from(&plan.backup_path);
    swap_single(plan.kind == "macos-app", &staged, &target, &backup)?;
    let mut done: Vec<(PathBuf, PathBuf)> = vec![(target, backup)];
    for c in &plan.companions {
        let c_target = PathBuf::from(&c.target_path);
        let c_staged = PathBuf::from(&c.staged_path);
        let c_backup = PathBuf::from(&c.backup_path);
        if let Err(e) = swap_single(false, &c_staged, &c_target, &c_backup) {
            for (t, b) in done.iter().rev() {
                rollback_single(t, b);
            }
            return Err(e);
        }
        done.push((c_target, c_backup));
    }
    Ok(())
}

#[cfg(windows)]
fn wait_pid_exit(pid: u32, timeout_ms: u64) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject};
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_OBJECT_0: u32 = 0;
    if pid == 0 {
        return true;
    }
    unsafe {
        let handle = OpenProcess(SYNCHRONIZE, 0, pid);
        if handle.is_null() {
            std::thread::sleep(Duration::from_millis(300));
            return true;
        }
        let res = WaitForSingleObject(handle, timeout_ms as u32);
        CloseHandle(handle);
        res == WAIT_OBJECT_0
    }
}

#[cfg(unix)]
fn wait_pid_exit(pid: u32, timeout_ms: u64) -> bool {
    if pid == 0 {
        return true;
    }
    let start = Instant::now();
    loop {
        let alive = unsafe { libc::kill(pid as i32, 0) } == 0
            || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM);
        if !alive {
            std::thread::sleep(Duration::from_millis(150));
            return true;
        }
        if start.elapsed() >= Duration::from_millis(timeout_ms) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn append_apply_log(plan_path: &Path, text: &str) {
    let Some(dir) = plan_path.parent() else { return };
    let log = dir.join("apply.log");
    let ts = now_ms();
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&log) {
        let _ = writeln!(f, "{ts} {text}");
    }
}

pub fn run_apply_helper(plan_path: &Path) -> i32 {
    let plan = match read_plan(plan_path) {
        Ok(p) => p,
        Err(e) => {
            append_apply_log(plan_path, &format!("error {e}"));
            return 1;
        }
    };
    if !wait_pid_exit(plan.pid, 60_000) {
        append_apply_log(plan_path, "error 等待主进程退出超时");
        return 1;
    }
    if let Err(e) = swap_paths(&plan) {
        append_apply_log(plan_path, &format!("error {e}"));
        return 1;
    }
    append_apply_log(plan_path, &format!("applied {} -> {}", plan.identity, plan.target_path));
    if plan.restart {
        let mut cmd = Command::new(&plan.launch_path);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        if let Some(parent) = Path::new(&plan.launch_path).parent() {
            cmd.current_dir(parent);
        }
        match cmd.spawn() {
            Ok(_) => append_apply_log(plan_path, &format!("restarted {}", plan.launch_path)),
            Err(e) => append_apply_log(plan_path, &format!("warn 重启失败：{e}")),
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Signer;
    use p256::ecdsa::{SigningKey, VerifyingKey};
    use p256::pkcs8::{EncodePublicKey, LineEnding};
    use rand_core::OsRng;

    fn test_keypair() -> (SigningKey, String) {
        let signing = SigningKey::random(&mut OsRng);
        let verifying = VerifyingKey::from(&signing);
        let der = verifying.to_public_key_der().unwrap();
        let b64 = base64::engine::general_purpose::STANDARD.encode(der.as_bytes());
        (signing, b64)
    }

    fn signed_manifest(signing: &SigningKey, channel: &str, version: &str, build: &str, sha: &str) -> Manifest {
        let identity = build_info::identity_for(channel, version, build);
        let sig: Signature = signing.sign(manifest_payload(&identity, sha).as_bytes());
        Manifest {
            channel: channel.to_string(),
            target: "win-x64".to_string(),
            latest: identity,
            version: version.to_string(),
            min: None,
            file: "dashcam-1.0.0-win-x64.zip".to_string(),
            sha256: sha.to_string(),
            size: 12,
            sig: base64::engine::general_purpose::STANDARD.encode(sig.to_bytes()),
            sig_alg: UPDATE_SIG_ALG.to_string(),
            notes: None,
            published_at: None,
            versions: None,
        }
    }

    #[test]
    fn verify_signature_and_decode_key() {
        let (signing, pub_b64) = test_keypair();
        let sha = "a".repeat(64);
        let manifest = signed_manifest(&signing, "release", "1.0.0", "dev", &sha);
        verify_manifest_with_key(&manifest, &pub_b64).expect("valid signature");
        let mut tampered = manifest.clone();
        tampered.sha256 = "b".repeat(64);
        assert!(verify_manifest_with_key(&tampered, &pub_b64).is_err());
        let _ = LineEnding::LF;
    }

    #[test]
    fn release_and_snapshot_decisions() {
        let (signing, _pubkey) = test_keypair();
        let sha = "a".repeat(64);
        let ctx_release = BuildContext {
            version: "1.0.0".to_string(),
            channel: "release".to_string(),
            target: "win-x64".to_string(),
            build_id: "dev".to_string(),
        };
        let same = signed_manifest(&signing, "release", "1.0.0", "dev", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_release, &same).unwrap(),
            UpdateDecision::UpToDate { .. }
        ));
        let newer = signed_manifest(&signing, "release", "1.2.0", "dev", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_release, &newer).unwrap(),
            UpdateDecision::Available(_)
        ));
        let older = signed_manifest(&signing, "release", "0.9.0", "dev", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_release, &older).unwrap(),
            UpdateDecision::UpToDate { .. }
        ));

        let ctx_snap = BuildContext {
            version: "1.0.0".to_string(),
            channel: "snapshot".to_string(),
            target: "win-x64".to_string(),
            build_id: "0000000a".to_string(),
        };
        let snap_same = signed_manifest(&signing, "snapshot", "1.0.0", "0000000a", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_snap, &snap_same).unwrap(),
            UpdateDecision::UpToDate { .. }
        ));
        let snap_newer = signed_manifest(&signing, "snapshot", "1.0.0", "0000000b", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_snap, &snap_newer).unwrap(),
            UpdateDecision::Available(_)
        ));
        let snap_older = signed_manifest(&signing, "snapshot", "1.0.0", "00000009", &sha);
        assert!(matches!(
            evaluate_decision(&ctx_snap, &snap_older).unwrap(),
            UpdateDecision::UpToDate { .. }
        ));

        let wrong_target = Manifest {
            target: "linux-x64".to_string(),
            ..newer
        };
        assert!(evaluate_decision(&ctx_release, &wrong_target).is_err());
    }

    #[test]
    fn safe_extract_and_swap() {
        let dir = tempfile::tempdir().unwrap();
        let zip_path = dir.path().join("pkg.zip");
        {
            let file = File::create(&zip_path).unwrap();
            let mut zip = zip::ZipWriter::new(file);
            let opts = zip::write::SimpleFileOptions::default();
            zip.start_file("bin/tool.bin", opts).unwrap();
            zip.write_all(b"new-binary").unwrap();
            zip.finish().unwrap();
        }
        let dest = dir.path().join("out");
        fs::create_dir_all(&dest).unwrap();
        extract_archive(&zip_path, "pkg.zip", &dest).unwrap();
        assert_eq!(
            fs::read_to_string(dest.join("bin/tool.bin")).unwrap(),
            "new-binary"
        );

        let target_dir = dir.path().join("target");
        fs::create_dir_all(&target_dir).unwrap();
        let target = target_dir.join("tool.bin");
        let staged = dir.path().join("staged.bin");
        fs::write(&target, b"old").unwrap();
        fs::write(&staged, b"new").unwrap();
        let plan = UpdatePlan {
            kind: "exe".to_string(),
            target_path: target.to_string_lossy().to_string(),
            launch_path: target.to_string_lossy().to_string(),
            staged_path: staged.to_string_lossy().to_string(),
            backup_path: format!("{}.old", target.display()),
            pid: 0,
            channel: "release".to_string(),
            target: "win-x64".to_string(),
            identity: "1.0.0".to_string(),
            version: "1.0.0".to_string(),
            restart: false,
            created_at: 0,
            companions: vec![],
        };
        swap_paths(&plan).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new");
        assert_eq!(fs::read_to_string(format!("{}.old", target.display())).unwrap(), "old");
    }

    fn test_plan(
        target: &Path,
        staged: &Path,
        backup: &Path,
        companions: Vec<CompanionSwap>,
    ) -> UpdatePlan {
        UpdatePlan {
            kind: "exe".to_string(),
            target_path: target.to_string_lossy().to_string(),
            launch_path: target.to_string_lossy().to_string(),
            staged_path: staged.to_string_lossy().to_string(),
            backup_path: backup.to_string_lossy().to_string(),
            pid: 0,
            channel: "release".to_string(),
            target: "win-x64".to_string(),
            identity: "1.0.0".to_string(),
            version: "1.0.0".to_string(),
            restart: false,
            created_at: 0,
            companions,
        }
    }

    #[test]
    fn companion_swap_replaces_main_and_cli() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let target = root.join("dashcam.bin");
        let staged = root.join("staged-main.bin");
        let backup = root.join("dashcam.bin.old");
        fs::write(&target, b"old-main").unwrap();
        fs::write(&staged, b"new-main").unwrap();
        let c_target = root.join("dashcam-cli.bin");
        let c_staged = root.join("staged-cli.bin");
        let c_backup = root.join("dashcam-cli.bin.old");
        fs::write(&c_target, b"old-cli").unwrap();
        fs::write(&c_staged, b"new-cli").unwrap();
        let plan = test_plan(
            &target,
            &staged,
            &backup,
            vec![CompanionSwap {
                target_path: c_target.to_string_lossy().to_string(),
                staged_path: c_staged.to_string_lossy().to_string(),
                backup_path: c_backup.to_string_lossy().to_string(),
            }],
        );
        swap_paths(&plan).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "new-main");
        assert_eq!(fs::read_to_string(&backup).unwrap(), "old-main");
        assert_eq!(fs::read_to_string(&c_target).unwrap(), "new-cli");
        assert_eq!(fs::read_to_string(&c_backup).unwrap(), "old-cli");
        assert!(!staged.exists());
        assert!(!c_staged.exists());
    }

    #[test]
    fn companion_swap_failure_rolls_back_main_and_earlier_companions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let target = root.join("dashcam.bin");
        let staged = root.join("staged-main.bin");
        let backup = root.join("dashcam.bin.old");
        fs::write(&target, b"old-main").unwrap();
        fs::write(&staged, b"new-main").unwrap();

        let c1_target = root.join("cli1.bin");
        let c1_staged = root.join("staged-cli1.bin");
        let c1_backup = root.join("cli1.bin.old");
        fs::write(&c1_target, b"old-cli1").unwrap();
        fs::write(&c1_staged, b"new-cli1").unwrap();

        let c2_target = root.join("cli2.bin");
        let c2_staged = root.join("missing-cli2.bin");
        let c2_backup = root.join("cli2.bin.old");
        fs::write(&c2_target, b"old-cli2").unwrap();

        let plan = test_plan(
            &target,
            &staged,
            &backup,
            vec![
                CompanionSwap {
                    target_path: c1_target.to_string_lossy().to_string(),
                    staged_path: c1_staged.to_string_lossy().to_string(),
                    backup_path: c1_backup.to_string_lossy().to_string(),
                },
                CompanionSwap {
                    target_path: c2_target.to_string_lossy().to_string(),
                    staged_path: c2_staged.to_string_lossy().to_string(),
                    backup_path: c2_backup.to_string_lossy().to_string(),
                },
            ],
        );
        let err = swap_paths(&plan).unwrap_err();
        assert!(err.contains("已下载的更新文件不存在"), "{err}");
        assert_eq!(fs::read_to_string(&target).unwrap(), "old-main");
        assert!(!backup.exists());
        assert_eq!(fs::read_to_string(&c1_target).unwrap(), "old-cli1");
        assert!(!c1_backup.exists());
        assert_eq!(fs::read_to_string(&c2_target).unwrap(), "old-cli2");
        assert!(!c2_backup.exists());
    }

    #[test]
    fn ready_update_requires_staged_main_and_companions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let update_dir = root.join("update");
        fs::create_dir_all(&update_dir).unwrap();
        let target = root.join("app.bin");
        let staged = root.join("staged.bin");
        let c_staged = root.join("staged-cli.bin");
        fs::write(&target, b"old").unwrap();
        fs::write(&staged, b"new").unwrap();
        fs::write(&c_staged, b"new-cli").unwrap();
        let mut plan = test_plan(
            &target,
            &staged,
            &root.join("app.bin.old"),
            vec![CompanionSwap {
                target_path: root.join("cli.bin").to_string_lossy().to_string(),
                staged_path: c_staged.to_string_lossy().to_string(),
                backup_path: root.join("cli.bin.old").to_string_lossy().to_string(),
            }],
        );
        plan.identity = "not-current-identity".to_string();
        let plan_path = update_dir.join("plan.json");
        write_plan(&plan_path, &plan).unwrap();
        assert!(read_ready_update(&update_dir).is_some());

        fs::remove_file(&c_staged).unwrap();
        assert!(read_ready_update(&update_dir).is_none());

        fs::write(&c_staged, b"new-cli").unwrap();
        plan.identity = crate::build_info::current_identity();
        write_plan(&plan_path, &plan).unwrap();
        assert!(read_ready_update(&update_dir).is_none());
    }

    #[test]
    fn find_staged_entry_accepts_flat_and_nested_archive_roots() {
        let flat = tempfile::tempdir().unwrap();
        fs::write(flat.path().join("pocketcc-dashcam"), b"flat").unwrap();
        assert_eq!(
            find_staged_entry(flat.path(), "pocketcc-dashcam", false).unwrap(),
            flat.path().join("pocketcc-dashcam")
        );
        assert!(find_staged_entry(flat.path(), "missing", false).is_none());

        let nested = tempfile::tempdir().unwrap();
        let content = nested.path().join("pocketcc-dashcam");
        let app_dir = content.join("pocketcc-dashcam.app");
        fs::create_dir_all(&app_dir).unwrap();
        let exe_suffix = if cfg!(windows) { ".exe" } else { "" };
        let main_name = format!("pocketcc-dashcam{exe_suffix}");
        let cli_name = format!("pocketcc-dashcam-cli{exe_suffix}");
        fs::write(content.join(&main_name), b"main").unwrap();
        fs::write(content.join(&cli_name), b"cli").unwrap();
        let staged = find_staged_entry(nested.path(), &main_name, false).unwrap();
        assert_eq!(staged, content.join(&main_name));
        assert_eq!(
            find_staged_entry(nested.path(), "pocketcc-dashcam.app", true).unwrap(),
            app_dir
        );

        let target_dir = tempfile::tempdir().unwrap();
        let companion = cli_companion(staged.parent().unwrap(), target_dir.path()).unwrap();
        assert_eq!(PathBuf::from(companion.staged_path), content.join(&cli_name));
        assert_eq!(
            PathBuf::from(companion.target_path),
            target_dir.path().join(&cli_name)
        );
    }
}
