//! Окно, на котором сейчас сидит кот. На Windows система сама сообщает о каждом его сдвиге
//! (SetWinEventHook), поэтому кот едет вместе с окном без опроса и рывков. На других системах
//! положение окон приходит только из общего опроса (overlay.rs).

use std::sync::atomic::{AtomicIsize, Ordering};
use tauri::AppHandle;

/// HWND окна под котом, 0 — кот не на окне.
static CARRIER: AtomicIsize = AtomicIsize::new(0);

/// Номер окна — как в `WinRect::id` (HWND в шестнадцатеричном виде).
fn parse(id: Option<&str>) -> isize {
    id.and_then(|s| usize::from_str_radix(s, 16).ok())
        .unwrap_or(0) as isize
}

#[tauri::command]
pub fn set_carrier(id: Option<String>) {
    CARRIER.store(parse(id.as_deref()), Ordering::Relaxed);
}

#[cfg(not(windows))]
pub fn watch(_app: AppHandle) {}

#[cfg(windows)]
pub fn watch(app: AppHandle) {
    use std::cell::RefCell;
    use std::thread;
    use tauri::Emitter;
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, EVENT_OBJECT_LOCATIONCHANGE, MSG, OBJID_WINDOW,
        WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    };

    thread_local! {
        static APP: RefCell<Option<AppHandle>> = const { RefCell::new(None) };
        static LAST: RefCell<Option<crate::wins::WinRect>> = const { RefCell::new(None) };
    }

    unsafe extern "system" fn on_event(
        _hook: HWINEVENTHOOK,
        _event: u32,
        hwnd: HWND,
        object: i32,
        _child: i32,
        _thread: u32,
        _time: u32,
    ) {
        // Событий много (в том числе от курсора): сразу отбрасываем чужие.
        if object != OBJID_WINDOW || hwnd as isize != CARRIER.load(Ordering::Relaxed) {
            return;
        }
        let Some(rect) = crate::wins::rect_of(hwnd) else {
            return;
        };
        let same = LAST.with(|l| l.borrow().as_ref() == Some(&rect));
        if same {
            return;
        }
        APP.with(|a| {
            if let Some(app) = a.borrow().as_ref() {
                let _ = app.emit_to(crate::CAT_WINDOW, "carrier", &rect);
            }
        });
        LAST.with(|l| *l.borrow_mut() = Some(rect));
    }

    let spawned = thread::Builder::new()
        .name("happymeow-carrier".into())
        .spawn(move || {
            APP.with(|a| *a.borrow_mut() = Some(app));
            unsafe {
                let hook = SetWinEventHook(
                    EVENT_OBJECT_LOCATIONCHANGE,
                    EVENT_OBJECT_LOCATIONCHANGE,
                    std::ptr::null_mut(),
                    Some(on_event),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
                if hook.is_null() {
                    return; // Остаётся общий опрос окон.
                }
                // Хук живёт, пока поток крутит очередь сообщений.
                let mut msg: MSG = std::mem::zeroed();
                while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
                    DispatchMessageW(&msg);
                }
            }
        });
    if let Err(e) = spawned {
        eprintln!("не удалось следить за окном под котом: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::parse;

    #[test]
    fn parses_window_id() {
        assert_eq!(parse(Some("1a2b")), 0x1a2b);
        assert_eq!(parse(Some("floor")), 0);
        assert_eq!(parse(None), 0);
    }
}
