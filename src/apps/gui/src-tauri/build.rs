fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "server_endpoint",
            "open_external",
            "open_module",
            "close_module",
            "module_windows",
            "configure_module",
        ]),
    ))
    .expect("failed to build Tauri configuration");
}
