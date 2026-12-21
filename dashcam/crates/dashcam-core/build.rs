use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let keys = manifest_dir.join("../../../extension/src/core/update-keys.js");
    println!("cargo:rerun-if-changed={}", keys.display());
    let src = fs::read_to_string(&keys).expect("读取 extension/src/core/update-keys.js 失败");
    let marker = "export const UPDATE_PUBKEY_SPKI";
    let start = src
        .find(marker)
        .expect("update-keys.js 缺少 UPDATE_PUBKEY_SPKI")
        + marker.len();
    let rest = &src[start..];
    let quote = rest.find('\'').expect("update-keys.js 公钥格式异常");
    let after = &rest[quote + 1..];
    let end = after.find('\'').expect("update-keys.js 公钥格式异常");
    println!("cargo:rustc-env=DASHCAM_UPDATE_PUBKEY_SPKI={}", &after[..end]);

    for key in [
        "DASHCAM_CHANNEL",
        "DASHCAM_UPDATE_BASE",
        "DASHCAM_TARGET",
        "DASHCAM_BUILD_ID",
    ] {
        println!("cargo:rerun-if-env-changed={key}");
        if let Ok(val) = env::var(key) {
            println!("cargo:rustc-env={key}={val}");
        }
    }
}
