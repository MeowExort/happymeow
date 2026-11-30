//! Какие программы сейчас звучат (Windows, звуковые сеансы). По ним кот понимает, что играет:
//! музыка, видео или мессенджер. На других системах список всегда неизвестен.

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

/// Звучащие программы: имена файлов строчными буквами, например "browser.exe".
/// None — система этого не сообщает.
static LAST: Mutex<Option<Vec<String>>> = Mutex::new(None);

#[tauri::command]
pub fn sounding_apps() -> Option<Vec<String>> {
    LAST.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Раз в секунду смотрит, кто звучит, и сообщает, когда список изменился.
pub fn watch(on_change: impl Fn(&Vec<String>) + Send + 'static) {
    if !cfg!(windows) {
        return;
    }
    thread::Builder::new()
        .name("happymeow-sounds".into())
        .spawn(move || {
            let mut source = platform::Source::new();
            loop {
                let now = source.current();
                let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
                let changed = last.as_ref() != Some(&now);
                if changed {
                    *last = Some(now.clone());
                }
                drop(last);
                if changed {
                    on_change(&now);
                }
                thread::sleep(Duration::from_millis(700));
            }
        })
        .ok();
}

#[cfg(windows)]
mod platform {
    use std::collections::HashMap;
    use std::time::{Duration, Instant};

    use windows::core::Interface;
    use windows::Win32::Foundation::S_OK;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2,
        IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    /// Тише этого программа молчит.
    const PEAK: f32 = 0.002;
    /// Сколько ещё считаем программу звучащей после последнего звука: в фильме бывают паузы.
    const HOLD: Duration = Duration::from_secs(5);

    pub struct Source {
        heard: HashMap<String, Instant>,
    }

    impl Source {
        pub fn new() -> Self {
            // SAFETY: поток наш собственный, COM включаем один раз.
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            Self {
                heard: HashMap::new(),
            }
        }

        pub fn current(&mut self) -> Vec<String> {
            // SAFETY: обычные вызовы COM, все указатели проверяет обёртка windows.
            let now = unsafe { active() }.unwrap_or_default();
            let t = Instant::now();
            for exe in now {
                self.heard.insert(exe, t);
            }
            self.heard.retain(|_, at| t.duration_since(*at) < HOLD);
            let mut list: Vec<String> = self.heard.keys().cloned().collect();
            list.sort();
            list
        }
    }

    unsafe fn active() -> windows::core::Result<Vec<String>> {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let devices = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        let mut out = Vec::new();
        for d in 0..devices.GetCount()? {
            let Ok(manager) = devices
                .Item(d)
                .and_then(|dev| dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None))
            else {
                continue;
            };
            let sessions = manager.GetSessionEnumerator()?;
            for i in 0..sessions.GetCount()? {
                let Ok(session) = sessions.GetSession(i) else {
                    continue;
                };
                if session.GetState() != Ok(AudioSessionStateActive) {
                    continue;
                }
                let (Ok(control), Ok(meter)) = (
                    session.cast::<IAudioSessionControl2>(),
                    session.cast::<IAudioMeterInformation>(),
                ) else {
                    continue;
                };
                // Системные звуки Windows — не программа.
                if control.IsSystemSoundsSession() == S_OK
                    || meter.GetPeakValue().unwrap_or(0.0) < PEAK
                {
                    continue;
                }
                if let Some(exe) = control.GetProcessId().ok().and_then(crate::wins::exe_of) {
                    out.push(exe);
                }
            }
        }
        Ok(out)
    }
}

#[cfg(not(windows))]
mod platform {
    pub struct Source;

    impl Source {
        pub fn new() -> Self {
            Self
        }

        pub fn current(&mut self) -> Vec<String> {
            Vec::new()
        }
    }
}
