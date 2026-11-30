//! Окна других программ: где они лежат, чтобы кот мог ходить по их верхнему краю.
//!
//! Возвращаем только обычные видимые окна (без свёрнутых, системных панелей и окон
//! самого Хэппи) в порядке «сверху вниз», как они перекрывают друг друга.
//! На Windows и Linux (X11) координаты в физических пикселях рабочего стола,
//! на macOS — в точках (логических пикселях), см. `UNITS_ARE_POINTS`.
//! В Wayland система не сообщает положение чужих окон, там список пустой.

use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WinRect {
    /// Постоянный номер окна, пока оно открыто.
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// Программа (имя файла строчными буквами) и заголовок, если система их сообщает.
    pub exe: String,
    pub title: String,
    /// Занимает монитор целиком, без рамки (видео или игра на весь экран).
    pub fullscreen: bool,
}

/// Окна меньше этого (в пикселях) не интересны: кот на них не поместится.
const MIN_SIZE: f64 = 120.0;

fn keep(r: &WinRect) -> bool {
    r.width >= MIN_SIZE && r.height >= MIN_SIZE / 2.0
}

#[cfg(windows)]
pub use platform::{exe_of, rect_of};
pub use platform::{list, UNITS_ARE_POINTS};

#[cfg(target_os = "windows")]
mod platform {
    use super::{keep, WinRect};
    use std::collections::HashMap;
    use std::mem::size_of;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowTextLengthW,
        GetWindowThreadProcessId, InternalGetWindowText, IsIconic, IsWindowVisible, GWL_EXSTYLE,
        GWL_STYLE, WS_CAPTION, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    pub const UNITS_ARE_POINTS: bool = false;

    /// Классы окон рабочего стола и панели задач.
    const SHELL_CLASSES: &[&str] = &[
        "Progman",
        "WorkerW",
        "Shell_TrayWnd",
        "Shell_SecondaryTrayWnd",
    ];

    struct Ctx {
        own_pid: u32,
        out: Vec<WinRect>,
    }

    unsafe fn class_name(hwnd: HWND) -> String {
        let mut buf = [0u16; 64];
        let n = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    unsafe extern "system" fn visit(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut Ctx);
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return 1;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == ctx.own_pid {
            return 1;
        }
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE) != 0 || GetWindowTextLengthW(hwnd) == 0 {
            return 1;
        }
        let mut cloaked = 0u32;
        let ok = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            &mut cloaked as *mut u32 as *mut _,
            size_of::<u32>() as u32,
        );
        if ok == 0 && cloaked != 0 {
            return 1; // окно на другом виртуальном рабочем столе или «спрятано» системой
        }
        if SHELL_CLASSES.contains(&class_name(hwnd).as_str()) {
            return 1;
        }
        let Some(mut rect) = rect_of(hwnd) else {
            return 1;
        };
        rect.exe = exe_of(pid).unwrap_or_default();
        rect.title = title_of(hwnd);
        rect.fullscreen = is_fullscreen(hwnd, &rect);
        if keep(&rect) {
            ctx.out.push(rect);
        }
        1
    }

    /// Видимая рамка окна (без тени).
    pub fn rect_of(hwnd: HWND) -> Option<WinRect> {
        let mut r: RECT = unsafe { std::mem::zeroed() };
        let got = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                &mut r as *mut RECT as *mut _,
                size_of::<RECT>() as u32,
            ) == 0
                || GetWindowRect(hwnd, &mut r) != 0
        };
        got.then(|| WinRect {
            id: format!("{:x}", hwnd as usize),
            x: r.left as f64,
            y: r.top as f64,
            width: (r.right - r.left) as f64,
            height: (r.bottom - r.top) as f64,
            exe: String::new(),
            title: String::new(),
            fullscreen: false,
        })
    }

    /// Имя файла программы строчными буквами. Запоминаем, чтобы не спрашивать систему каждый раз.
    pub fn exe_of(pid: u32) -> Option<String> {
        static CACHE: Mutex<Option<HashMap<u32, (Instant, String)>>> = Mutex::new(None);
        let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        let cache = guard.get_or_insert_with(HashMap::new);
        if let Some((at, name)) = cache.get(&pid) {
            if at.elapsed() < Duration::from_secs(30) {
                return Some(name.clone());
            }
        }
        let mut buf = [0u16; 512];
        let mut len = buf.len() as u32;
        let ok = unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if process.is_null() {
                return None;
            }
            let ok = QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) != 0;
            CloseHandle(process);
            ok
        };
        if !ok {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let name = path.rsplit('\\').next().unwrap_or(&path).to_lowercase();
        cache.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(60));
        cache.insert(pid, (Instant::now(), name.clone()));
        Some(name)
    }

    unsafe fn title_of(hwnd: HWND) -> String {
        let mut buf = [0u16; 256];
        // InternalGetWindowText не ждёт ответа чужого окна, поэтому не зависнет вместе с ним.
        let n = InternalGetWindowText(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    unsafe fn is_fullscreen(hwnd: HWND, r: &WinRect) -> bool {
        if GetWindowLongW(hwnd, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION {
            return false;
        }
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return false;
        }
        let m = info.rcMonitor;
        r.x <= m.left as f64
            && r.y <= m.top as f64
            && r.x + r.width >= m.right as f64
            && r.y + r.height >= m.bottom as f64
    }

    pub fn list() -> Vec<WinRect> {
        let mut ctx = Ctx {
            own_pid: unsafe { GetCurrentProcessId() },
            out: Vec::new(),
        };
        // EnumWindows обходит окна верхнего уровня от верхнего к нижнему.
        unsafe { EnumWindows(Some(visit), &mut ctx as *mut Ctx as LPARAM) };
        ctx.out
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{keep, WinRect};
    use objc2_core_foundation::CGRect;
    use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType};
    use objc2_core_graphics::{
        kCGNullWindowID, kCGWindowBounds, kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID,
        CGRectMakeWithDictionaryRepresentation, CGWindowListCopyWindowInfo, CGWindowListOption,
    };

    /// На macOS система отдаёт координаты окон в точках, а не в пикселях.
    pub const UNITS_ARE_POINTS: bool = true;

    fn number(dict: &CFDictionary<CFString, CFType>, key: &CFString) -> Option<i64> {
        let v = dict.get(key)?;
        v.downcast_ref::<CFNumber>()?.as_i64()
    }

    pub fn list() -> Vec<WinRect> {
        let own_pid = std::process::id() as i64;
        let options =
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
        let Some(array): Option<CFRetained<CFArray>> =
            CGWindowListCopyWindowInfo(options, kCGNullWindowID)
        else {
            return Vec::new();
        };
        // Порядок списка — спереди назад, как нам и нужно.
        let array: CFRetained<CFArray<CFDictionary<CFString, CFType>>> =
            unsafe { CFRetained::cast_unchecked(array) };
        let mut out = Vec::new();
        for dict in array.iter() {
            let (layer_key, pid_key, num_key, bounds_key) = unsafe {
                (
                    kCGWindowLayer,
                    kCGWindowOwnerPID,
                    kCGWindowNumber,
                    kCGWindowBounds,
                )
            };
            // Слой 0 — обычные окна программ (не меню, не Dock, не панели).
            if number(&dict, layer_key) != Some(0) || number(&dict, pid_key) == Some(own_pid) {
                continue;
            }
            let Some(bounds) = dict.get(bounds_key) else {
                continue;
            };
            let Some(bounds) = bounds.downcast_ref::<CFDictionary>() else {
                continue;
            };
            let mut rect = CGRect::default();
            if !unsafe { CGRectMakeWithDictionaryRepresentation(Some(bounds), &mut rect) } {
                continue;
            }
            let r = WinRect {
                id: number(&dict, num_key).unwrap_or_default().to_string(),
                x: rect.origin.x,
                y: rect.origin.y,
                width: rect.size.width,
                height: rect.size.height,
                exe: String::new(),
                title: String::new(),
                fullscreen: false,
            };
            if keep(&r) {
                out.push(r);
            }
        }
        out
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::{keep, WinRect};
    use std::ffi::CString;
    use std::os::raw::{c_int, c_long, c_uchar, c_uint, c_ulong};
    use std::ptr;
    use std::sync::OnceLock;
    use x11_dl::xlib::{self, Xlib};

    pub const UNITS_ARE_POINTS: bool = false;

    struct X {
        lib: Xlib,
        display: *mut xlib::Display,
    }
    // Дисплей открываем один раз и пользуемся им только из потока наблюдения за окнами.
    unsafe impl Send for X {}
    unsafe impl Sync for X {}

    fn connect() -> Option<&'static X> {
        static X11: OnceLock<Option<X>> = OnceLock::new();
        X11.get_or_init(|| {
            // В Wayland без XWayland положение чужих окон узнать нельзя.
            let lib = Xlib::open().ok()?;
            let display = unsafe { (lib.XOpenDisplay)(ptr::null()) };
            if display.is_null() {
                return None;
            }
            Some(X { lib, display })
        })
        .as_ref()
    }

    unsafe fn atom(x: &X, name: &str) -> xlib::Atom {
        let c = CString::new(name).unwrap();
        (x.lib.XInternAtom)(x.display, c.as_ptr(), xlib::False)
    }

    /// Читает свойство-массив (окна, атомы или числа) целиком.
    unsafe fn property(x: &X, window: c_ulong, name: &str, kind: xlib::Atom) -> Vec<c_ulong> {
        let mut actual_type = 0;
        let mut format: c_int = 0;
        let mut count: c_ulong = 0;
        let mut after: c_ulong = 0;
        let mut data: *mut c_uchar = ptr::null_mut();
        let status = (x.lib.XGetWindowProperty)(
            x.display,
            window,
            atom(x, name),
            0,
            4096,
            xlib::False,
            kind,
            &mut actual_type,
            &mut format,
            &mut count,
            &mut after,
            &mut data,
        );
        if status != 0 || data.is_null() {
            return Vec::new();
        }
        // Xlib отдаёт 32-битные значения как long.
        let values = std::slice::from_raw_parts(data as *const c_long, count as usize)
            .iter()
            .map(|v| *v as c_ulong)
            .collect();
        (x.lib.XFree)(data as *mut _);
        values
    }

    pub fn list() -> Vec<WinRect> {
        let Some(x) = connect() else {
            return Vec::new();
        };
        let own_pid = std::process::id() as c_ulong;
        unsafe {
            let root = (x.lib.XDefaultRootWindow)(x.display);
            // Окна приложений снизу вверх; нам нужно сверху вниз.
            let mut windows = property(x, root, "_NET_CLIENT_LIST_STACKING", xlib::XA_WINDOW);
            windows.reverse();
            let hidden = atom(x, "_NET_WM_STATE_HIDDEN");
            let normal = atom(x, "_NET_WM_WINDOW_TYPE_NORMAL");
            let mut out = Vec::new();
            for w in windows {
                if property(x, w, "_NET_WM_PID", xlib::XA_CARDINAL).first() == Some(&own_pid) {
                    continue;
                }
                if property(x, w, "_NET_WM_STATE", xlib::XA_ATOM).contains(&hidden) {
                    continue;
                }
                let types = property(x, w, "_NET_WM_WINDOW_TYPE", xlib::XA_ATOM);
                if !types.is_empty() && !types.contains(&normal) {
                    continue;
                }
                let mut attrs: xlib::XWindowAttributes = std::mem::zeroed();
                if (x.lib.XGetWindowAttributes)(x.display, w, &mut attrs) == 0
                    || attrs.map_state != xlib::IsViewable
                {
                    continue;
                }
                let (mut gx, mut gy, mut child) = (0, 0, 0);
                (x.lib.XTranslateCoordinates)(
                    x.display, w, root, 0, 0, &mut gx, &mut gy, &mut child,
                );
                // Рамка с заголовком, которую рисует оконный менеджер.
                let frame = property(x, w, "_NET_FRAME_EXTENTS", xlib::XA_CARDINAL);
                let (left, right, top, bottom) = match frame.as_slice() {
                    [l, r, t, b, ..] => (*l as f64, *r as f64, *t as f64, *b as f64),
                    _ => (0.0, 0.0, 0.0, 0.0),
                };
                let r = WinRect {
                    id: format!("{w:x}"),
                    x: gx as f64 - left,
                    y: gy as f64 - top,
                    width: attrs.width as c_uint as f64 + left + right,
                    height: attrs.height as c_uint as f64 + top + bottom,
                    exe: String::new(),
                    title: String::new(),
                    fullscreen: false,
                };
                if keep(&r) {
                    out.push(r);
                }
            }
            out
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform {
    use super::WinRect;
    pub const UNITS_ARE_POINTS: bool = false;
    pub fn list() -> Vec<WinRect> {
        Vec::new()
    }
}
