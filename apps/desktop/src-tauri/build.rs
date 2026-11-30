fn main() {
    // ScreenCaptureKit есть только в macOS 12.3+, а приложение запускается и на старых:
    // подключаем фреймворк «слабо», а перед использованием проверяем версию системы.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    }
    tauri_build::build()
}
