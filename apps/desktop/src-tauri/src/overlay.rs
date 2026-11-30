//! Прозрачное окно на весь экран, в котором живёт кот. При нескольких мониторах окно
//! стоит на одном из них и переезжает вслед за котом (см. monitors.rs).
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
use tauri::{
    AppHandle, Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

use crate::hit::{to_window_logical, Rect};
use crate::monitors::{at_point, neighbor, Area, Side};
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
    /// Верх рабочей области (ниже строки меню macOS).
    pub top_y: f64,
    /// Левая и правая граница, по которым кот может ходить.
    pub min_x: f64,
    pub max_x: f64,
    pub scale_factor: f64,
    /// Начало экрана в физических пикселях рабочего стола.
    pub origin_x: f64,
    pub origin_y: f64,
    /// Есть ли соседний монитор слева и справа: туда кот может уйти.
    pub has_left: bool,
    pub has_right: bool,
}

/// На каком мониторе сейчас окно кота (индекс в списке мониторов и его прямоугольник).
#[derive(Default)]
pub struct CurrentMonitor(pub Mutex<Option<Area>>);

fn area_of(m: &Monitor) -> Area {
    Area {
        x: m.position().x,
        y: m.position().y,
        width: m.size().width as i32,
        height: m.size().height as i32,
    }
}

fn monitors(app: &AppHandle) -> tauri::Result<(Vec<Monitor>, Vec<Area>)> {
    let list = app.available_monitors()?;
    let areas = list.iter().map(area_of).collect();
    Ok((list, areas))
}

/// Индекс монитора, на котором окно кота; если он пропал (отключили) — основной.
fn current_index(app: &AppHandle, areas: &[Area], list: &[Monitor]) -> Option<usize> {
    let stored = *app.state::<CurrentMonitor>().0.lock().ok()?;
    if let Some(i) = stored.and_then(|a| areas.iter().position(|m| *m == a)) {
        return Some(i);
    }
    let primary = app.primary_monitor().ok().flatten().map(|m| area_of(&m));
    primary
        .and_then(|p| areas.iter().position(|m| *m == p))
        .or(if list.is_empty() { None } else { Some(0) })
}

#[tauri::command]
pub fn overlay_info(app: AppHandle) -> Result<OverlayInfo, String> {
    let (list, areas) = monitors(&app).map_err(|e| e.to_string())?;
    let i = current_index(&app, &areas, &list).ok_or("нет мониторов")?;
    Ok(info_for(&list, &areas, i))
}

fn info_for(list: &[Monitor], areas: &[Area], i: usize) -> OverlayInfo {
    let monitor = &list[i];
    let scale = monitor.scale_factor();
    let size = monitor.size();
    let pos = monitor.position();
    let work = monitor.work_area();
    let to_logical = |v: f64| v / scale;
    OverlayInfo {
        width: to_logical(size.width as f64),
        height: to_logical(size.height as f64),
        floor_y: to_logical((work.position.y + work.size.height as i32 - pos.y) as f64),
        top_y: to_logical((work.position.y - pos.y) as f64),
        min_x: to_logical((work.position.x - pos.x) as f64),
        max_x: to_logical((work.position.x + work.size.width as i32 - pos.x) as f64),
        scale_factor: scale,
        origin_x: pos.x as f64,
        origin_y: pos.y as f64,
        has_left: neighbor(areas, i, Side::Left).is_some(),
        has_right: neighbor(areas, i, Side::Right).is_some(),
    }
}

/// Растягивает окно кота на монитор целиком.
fn place(app: &AppHandle, window: &WebviewWindow, area: Area) -> tauri::Result<()> {
    window.set_position(PhysicalPosition::new(area.x, area.y))?;
    window.set_size(PhysicalSize::new(area.width as u32, area.height as u32))?;
    if let Ok(mut cur) = app.state::<CurrentMonitor>().0.lock() {
        *cur = Some(area);
    }
    Ok(())
}

/// Куда переехать окну кота.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MoveTarget {
    Left,
    Right,
    /// На монитор, где сейчас курсор.
    Cursor,
    /// На монитор, где точка `point`.
    Point,
}

/// Переносит окно кота на соседний монитор или туда, где курсор.
/// Возвращает сведения о новом экране, или None, если переезжать некуда.
#[tauri::command]
pub fn move_overlay(
    app: AppHandle,
    target: MoveTarget,
    point: Option<(f64, f64)>,
) -> Result<Option<OverlayInfo>, String> {
    let window = app.get_webview_window(CAT_WINDOW).ok_or("нет окна кота")?;
    let (list, areas) = monitors(&app).map_err(|e| e.to_string())?;
    let Some(cur) = current_index(&app, &areas, &list) else {
        return Ok(None);
    };
    let next = match target {
        MoveTarget::Left => neighbor(&areas, cur, Side::Left),
        MoveTarget::Right => neighbor(&areas, cur, Side::Right),
        MoveTarget::Cursor => app
            .cursor_position()
            .ok()
            .and_then(|p| at_point(&areas, p.x, p.y)),
        MoveTarget::Point => point.and_then(|(x, y)| at_point(&areas, x, y)),
    };
    let Some(next) = next.filter(|n| *n != cur) else {
        return Ok(None);
    };
    place(&app, &window, areas[next]).map_err(|e| e.to_string())?;
    Ok(Some(info_for(&list, &areas, next)))
}

/// Создаёт окно кота на основном мониторе.
pub fn create_cat_window(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, CAT_WINDOW, WebviewUrl::App("index.html".into()))
        .title("Хэппи")
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .visible(false)
        .inner_size(1280.0, 800.0)
        .additional_browser_args(crate::BROWSER_ARGS)
        .build()?;
    let monitor = app
        .primary_monitor()?
        .or(app.available_monitors()?.into_iter().next());
    if let Some(m) = monitor {
        place(app, &window, area_of(&m))?;
    }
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

/// Окна других программ в физических пикселях рабочего стола и начало окна кота: в пиксели окна
/// кота их переводит фронтенд. Так список не устаревает, когда окно кота переезжает.
#[derive(Serialize, Clone, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
struct WindowsEvent {
    origin_x: f64,
    origin_y: f64,
    boxes: Vec<crate::wins::WinRect>,
}

/// Раз в 250 мс сообщает фронтенду, где лежат окна других программ (если что-то изменилось).
/// За окном под котом на Windows следит ещё carrier.rs: без опроса и чаще.
pub fn start_window_watch(app: AppHandle) {
    thread::spawn(move || {
        let mut last: Option<WindowsEvent> = None;
        // Пока окна двигаются, смотрим часто (кот едет плавно), в покое — редко.
        let mut busy_until = std::time::Instant::now();
        loop {
            let busy = std::time::Instant::now() < busy_until;
            thread::sleep(Duration::from_millis(if busy { 33 } else { 250 }));
            let Some(window) = app.get_webview_window(CAT_WINDOW) else {
                continue;
            };
            let (Ok(origin), Ok(scale)) = (window.inner_position(), window.scale_factor()) else {
                continue;
            };
            // На macOS координаты окон в точках: приводим к пикселям окна кота.
            let k = if crate::wins::UNITS_ARE_POINTS {
                scale
            } else {
                1.0
            };
            let event = WindowsEvent {
                origin_x: origin.x as f64,
                origin_y: origin.y as f64,
                boxes: crate::wins::list()
                    .into_iter()
                    .map(|w| crate::wins::WinRect {
                        x: w.x * k,
                        y: w.y * k,
                        width: w.width * k,
                        height: w.height * k,
                        id: w.id,
                    })
                    .collect(),
            };
            if last.as_ref() != Some(&event) {
                busy_until = std::time::Instant::now() + Duration::from_millis(1500);
                let _ = window.emit_to(CAT_WINDOW, "windows", &event);
                last = Some(event);
            }
        }
    });
}
