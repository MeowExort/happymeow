//! Значок в трее (в строке меню на macOS) и его меню.
//!
//! Меню только сообщает фронтенду, что выбрано (событие `tray`), а состояние
//! галочек присылает фронтенд командой `set_tray_state`: настройки хранятся там.

use serde::{Deserialize, Serialize};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder, Wry};

use crate::{CAT_WINDOW, SETTINGS_WINDOW};

const TRAY_ID: &str = "main";

/// Состояние галочек в меню.
#[derive(Deserialize, Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrayState {
    pub style: String,
    pub sound: bool,
    pub quiet: bool,
    pub sing: bool,
    pub hidden: bool,
}

struct Items {
    cartoon: CheckMenuItem<Wry>,
    chibi: CheckMenuItem<Wry>,
    sound: CheckMenuItem<Wry>,
    quiet: CheckMenuItem<Wry>,
    sing: CheckMenuItem<Wry>,
    hidden: CheckMenuItem<Wry>,
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let cartoon =
        CheckMenuItem::with_id(app, "style:cartoon", "Мультяшный", true, true, None::<&str>)?;
    let chibi = CheckMenuItem::with_id(app, "style:chibi", "Чиби", true, false, None::<&str>)?;
    let style = Submenu::with_items(app, "Стиль", true, &[&cartoon, &chibi])?;
    let sound = CheckMenuItem::with_id(app, "sound", "Звук", true, true, None::<&str>)?;
    let quiet = CheckMenuItem::with_id(app, "quiet", "Не мешать", true, false, None::<&str>)?;
    let sing = CheckMenuItem::with_id(
        app,
        "sing",
        "Качать головой под музыку",
        true,
        false,
        None::<&str>,
    )?;
    let hidden = CheckMenuItem::with_id(app, "hidden", "Спрятать кота", true, false, None::<&str>)?;
    let call = MenuItem::with_id(app, "call", "Позвать Хэппи", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Настройки и аккаунт…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &call,
            &PredefinedMenuItem::separator(app)?,
            &style,
            &sound,
            &quiet,
            &sing,
            &hidden,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &quit,
        ],
    )?;
    app.manage(Items {
        cartoon,
        chibi,
        sound,
        quiet,
        sing,
        hidden,
    });

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Хэппи")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "quit" => app.exit(0),
                "settings" => {
                    let _ = open_settings(app);
                }
                _ => {
                    let _ = app.emit_to(CAT_WINDOW, "tray", id.to_string());
                }
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder.icon_as_template(false);
    }
    builder.build(app)?;
    Ok(())
}

#[tauri::command]
pub fn set_tray_state(app: AppHandle, state: TrayState) -> Result<(), String> {
    let items = app.state::<Items>();
    let res: tauri::Result<()> = (|| {
        items.cartoon.set_checked(state.style == "cartoon")?;
        items.chibi.set_checked(state.style == "chibi")?;
        items.sound.set_checked(state.sound)?;
        items.quiet.set_checked(state.quiet)?;
        items.sing.set_checked(state.sing)?;
        items.hidden.set_checked(state.hidden)?;
        Ok(())
    })();
    res.map_err(|e| e.to_string())
}

pub fn open_settings<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window(SETTINGS_WINDOW) {
        w.show()?;
        w.unminimize()?;
        w.set_focus()?;
        return Ok(());
    }
    WebviewWindowBuilder::new(
        app,
        SETTINGS_WINDOW,
        WebviewUrl::App("settings.html".into()),
    )
    .title("Хэппи — настройки")
    .inner_size(440.0, 600.0)
    .resizable(true)
    .center()
    .additional_browser_args(crate::BROWSER_ARGS)
    .build()?;
    Ok(())
}

#[tauri::command]
pub fn open_settings_window(app: AppHandle) -> Result<(), String> {
    open_settings(&app).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn quit_app(app: AppHandle) {
    app.exit(0);
}
