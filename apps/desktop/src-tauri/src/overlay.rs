//! Прозрачное окно на весь экран, в котором живёт кот.
//!
//! Окно пропускает клики насквозь везде, кроме самого кота. Webview в режиме
//! «клики насквозь» не получает событий мыши, поэтому курсор отслеживаем здесь,
//! в Rust: раз в 33 мс сравниваем его с прямоугольником кота и включаем
//! или выключаем пропуск кликов. Заодно передаём положение курсора в окно,
//! чтобы кот мог на него реагировать.

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::hit::{to_window_logical, Rect};
use crate::CAT_WINDOW;

/// Где сейчас нарисован кот (логические пиксели окна). Пишет фронтенд.
#[derive(Default)]
pub struct CatRect(pub Mutex<Rect>);

#[tauri::command]
pub fn set_cat_rect(state: tauri::State<'_, CatRect>, rect: Rect) {
    if let Ok(mut r) = state.0.lock() {
        *r = rect;
    }
}

/// Сведения об экране для фронтенда: где пол (низ рабочей области без панели задач).
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct OverlayInfo {
    pub width: f64,
    pub height: f64,
    /// Y пола в логических пикселях окна.
    pub floor_y: f64,
    /// Левая и правая граница, по которым кот может ходить.
    pub min_x: f64,
    pub max_x: f64,
    pub scale_factor: f64,
}

#[tauri::command]
pub fn overlay_info(app: AppHandle) -> Result<OverlayInfo, String> {
    compute_info(&app).map_err(|e| e.to_string())
}

fn compute_info(app: &AppHandle) -> tauri::Result<OverlayInfo> {
    let window = app
        .get_webview_window(CAT_WINDOW)
        .ok_or(tauri::Error::WindowNotFound)?;
    let monitor = window
        .current_monitor()?
        .or(app.primary_monitor()?)
        .ok_or(tauri::Error::WindowNotFound)?;
    let scale = monitor.scale_factor();
    let size = monitor.size();
    let pos = monitor.position();
    let work = monitor.work_area();
    let to_logical = |v: f64| v / scale;
    Ok(OverlayInfo {
        width: to_logical(size.width as f64),
        height: to_logical(size.height as f64),
        floor_y: to_logical((work.position.y + work.size.height as i32 - pos.y) as f64),
        min_x: to_logical((work.position.x - pos.x) as f64),
        max_x: to_logical((work.position.x + work.size.width as i32 - pos.x) as f64),
        scale_factor: scale,
    })
}

/// Создаёт окно кота размером с основной монитор.
pub fn create_cat_window(app: &AppHandle) -> tauri::Result<()> {
    let monitor = app.primary_monitor()?;
    let mut builder =
        WebviewWindowBuilder::new(app, CAT_WINDOW, WebviewUrl::App("index.html".into()))
            .title("Хэппи")
            .transparent(true)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false)
            .visible(false);
    if let Some(m) = &monitor {
        let scale = m.scale_factor();
        let size = m.size();
        let pos = m.position();
        builder = builder
            .inner_size(size.width as f64 / scale, size.height as f64 / scale)
            .position(pos.x as f64 / scale, pos.y as f64 / scale);
    } else {
        builder = builder.inner_size(1280.0, 800.0);
    }
    let window = builder.build()?;
    window.set_ignore_cursor_events(true)?;
    // На macOS окно должно быть видно и на полноэкранных приложениях, на всех рабочих столах.
    #[cfg(target_os = "macos")]
    window.set_visible_on_all_workspaces(true)?;
    window.show()?;
    Ok(())
}

#[derive(Serialize, Clone)]
struct CursorEvent {
    x: f64,
    y: f64,
    over_cat: bool,
}

/// Следит за курсором и переключает пропуск кликов.
pub fn start_cursor_watch(app: AppHandle) {
    thread::spawn(move || {
        let mut ignoring = true;
        let mut last: Option<(f64, f64)> = None;
        loop {
            thread::sleep(Duration::from_millis(33));
            let Some(window) = app.get_webview_window(CAT_WINDOW) else {
                continue;
            };
            let (Ok(cursor), Ok(origin), Ok(scale)) = (
                app.cursor_position(),
                window.inner_position(),
                window.scale_factor(),
            ) else {
                continue;
            };
            let (x, y) = to_window_logical(
                (cursor.x, cursor.y),
                (origin.x as f64, origin.y as f64),
                scale,
            );
            let over = app
                .state::<CatRect>()
                .0
                .lock()
                .map(|r| r.contains(x, y))
                .unwrap_or(false);
            if over == ignoring {
                ignoring = !over;
                let _ = window.set_ignore_cursor_events(ignoring);
            }
            let moved = last.is_none_or(|(lx, ly)| (lx - x).abs() > 0.5 || (ly - y).abs() > 0.5);
            if moved {
                last = Some((x, y));
                let _ = window.emit_to(
                    CAT_WINDOW,
                    "cursor",
                    CursorEvent {
                        x,
                        y,
                        over_cat: over,
                    },
                );
            }
        }
    });
}
