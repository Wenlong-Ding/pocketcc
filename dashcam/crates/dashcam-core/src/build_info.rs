use serde::Serialize;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const UPDATE_SIG_ALG: &str = "ecdsa-p256-sha256";

pub fn channel() -> &'static str {
    match option_env!("DASHCAM_CHANNEL").unwrap_or("dev") {
        "release" => "release",
        "snapshot" => "snapshot",
        _ => "dev",
    }
}

pub fn update_base() -> &'static str {
    option_env!("DASHCAM_UPDATE_BASE").unwrap_or("")
}

pub fn target() -> String {
    if let Some(t) = option_env!("DASHCAM_TARGET") {
        if !t.is_empty() {
            return t.to_string();
        }
    }
    default_target().to_string()
}

pub fn default_target() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "win-x64",
        ("windows", "aarch64") => "win-arm64",
        ("macos", "aarch64") => "mac-arm64",
        ("macos", "x86_64") => "mac-x64",
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") => "linux-arm64",
        _ => "unknown",
    }
}

pub fn build_id() -> &'static str {
    match option_env!("DASHCAM_BUILD_ID") {
        Some(v) if !v.is_empty() => v,
        _ => "dev",
    }
}

pub fn build_id_short() -> &'static str {
    let b = build_id();
    match b.char_indices().nth(8) {
        Some((idx, _)) => &b[..idx],
        None => b,
    }
}

pub fn identity_for(channel: &str, version: &str, build_id: &str) -> String {
    if channel == "release" {
        version.to_string()
    } else {
        let short = match build_id.char_indices().nth(8) {
            Some((idx, _)) => &build_id[..idx],
            None => build_id,
        };
        format!("{version}@{short}")
    }
}

pub fn current_identity() -> String {
    identity_for(channel(), VERSION, build_id())
}

pub fn updates_enabled() -> bool {
    channel() != "dev" && !update_base().is_empty()
}

pub fn update_pubkey_spki() -> &'static str {
    env!("DASHCAM_UPDATE_PUBKEY_SPKI")
}

pub fn user_agent() -> String {
    format!("PocketCC-Dashcam/{} ({})", VERSION, target())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub version: String,
    pub channel: String,
    pub target: String,
    pub build_id: String,
    pub identity: String,
    pub update_base: String,
    pub updates_enabled: bool,
    pub user_agent: String,
    pub sig_alg: String,
}

pub fn build_info() -> BuildInfo {
    BuildInfo {
        version: VERSION.to_string(),
        channel: channel().to_string(),
        target: target(),
        build_id: build_id().to_string(),
        identity: current_identity(),
        update_base: update_base().to_string(),
        updates_enabled: updates_enabled(),
        user_agent: user_agent(),
        sig_alg: UPDATE_SIG_ALG.to_string(),
    }
}
