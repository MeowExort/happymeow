mod carrier;
mod hit;
mod listen;
mod media;
mod monitors;
mod overlay;
mod sounds;
mod tray;
mod wins;

use tauri::{Emitter, Manager};

/// Окно, в котором живёт кот.
pub const CAT_WINDOW: &str = "cat";
/// Окно настроек и входа в аккаунт.
pub const SETTINGS_WINDOW: &str = "settings";

/// Параметры WebView2 (только Windows) — одинаковые для всех окон, иначе второе окно не
/// создастся. Стандартные параметры Tauri плюс звук без клика: кот должен мяукать под
/// музыку сразу после запуска.
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
    --autoplay-policy=no-user-gesture-required";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Второй запуск приложения просто открывает настройки уже запущенного.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let _ = tray::open_settings(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(overlay::CatRect::default())
        .manage(overlay::CurrentMonitor::default())
        .manage(listen::Listening::default())
        .invoke_handler(tauri::generate_handler![
            overlay::set_cat_rect,
            overlay::overlay_info,
            overlay::move_overlay,
            carrier::set_carrier,
            media::media_state,
            sounds::sounding_apps,
            listen::start_listening,
            listen::stop_listening,
            tray::set_tray_state,
            tray::open_settings_window,
            tray::quit_app,
        ])
        .setup(|app| {
            // На macOS кот не должен появляться в Dock и в переключателе приложений.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            overlay::create_cat_window(app.handle())?;
            tray::create(app.handle())?;
            overlay::start_cursor_watch(app.handle().clone());
            overlay::start_window_watch(app.handle().clone());
            carrier::watch(app.handle().clone());
            let handle = app.handle().clone();
            sounds::watch(move |apps| {
                let _ = handle.emit_to(CAT_WINDOW, "sounds", apps);
            });
            let handle = app.handle().clone();
            media::watch(move |state| {
                let _ = handle.emit_to(CAT_WINDOW, "media", state);
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            // Закрытие окна настроек не завершает приложение: кот остаётся жить.
            if window.label() == SETTINGS_WINDOW {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("не удалось запустить приложение Хэппи")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                // Выходим только по явной команде «Выход» (код задан), а не когда закрылись окна.
                if code.is_none() && app.get_webview_window(CAT_WINDOW).is_some() {
                    api.prevent_exit();
                }
            }
        });
}
