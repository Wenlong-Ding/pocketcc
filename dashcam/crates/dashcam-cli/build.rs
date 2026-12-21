fn main() {
    println!("cargo:rerun-if-changed=../../app/src-tauri/icons/icon.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        let mut res = tauri_winres::WindowsResource::new();
        res.set_icon("../../app/src-tauri/icons/icon.ico");
        res.compile()
            .expect("failed to embed Windows icon into pocketcc-dashcam-cli");
    }
}
