//! Что сейчас играет: чтобы кот понял, что вы смотрите видео, и сел смотреть вместе с вами.
//!
//! На Windows браузеры и плееры сообщают системе о воспроизведении (то же, что видно
//! в плашке громкости): играет ли что-то, какая программа и иногда — видео это или музыка.
//! На macOS и Linux пока ничего не сообщаем: там кот смотрит видео, только когда
//! на весь экран открыто окно и идёт звук (это решает окно кота).

use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde::Serialize;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaState {
    /// Что-то сейчас воспроизводится.
    pub playing: bool,
    /// "video", "music" или None, если программа не сказала.
    pub kind: Option<&'static str>,
    /// Какая программа играет (идентификатор Windows), например "Chrome" или "Spotify.exe".
    pub app: String,
}

/// Последнее известное состояние: окно кота спрашивает его при запуске.
static LAST: Mutex<Option<MediaState>> = Mutex::new(None);

#[tauri::command]
pub fn media_state() -> MediaState {
    LAST.lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default()
}

/// Раз в секунду смотрит, что играет, и сообщает, когда это изменилось.
pub fn watch(on_change: impl Fn(&MediaState) + Send + 'static) {
    thread::Builder::new()
        .name("happymeow-media".into())
        .spawn(move || {
            let mut source = platform::Source::new();
            let mut last = MediaState::default();
            loop {
                let now = source.current();
                if now != last {
                    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(now.clone());
                    on_change(&now);
                    last = now;
                }
                thread::sleep(Duration::from_secs(1));
            }
        })
        .ok();
}

#[cfg(windows)]
mod platform {
    use super::MediaState;
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    use windows::Media::MediaPlaybackType;
    use windows::Win32::System::WinRT::{RoInitialize, RO_INIT_MULTITHREADED};

    pub struct Source {
        manager: Option<Manager>,
    }

    impl Source {
        pub fn new() -> Self {
            // Поток наш собственный: включаем в нём WinRT.
            unsafe {
                let _ = RoInitialize(RO_INIT_MULTITHREADED);
            }
            Self { manager: None }
        }

        fn manager(&mut self) -> Option<&Manager> {
            if self.manager.is_none() {
                self.manager = Manager::RequestAsync().and_then(|op| op.get()).ok();
            }
            self.manager.as_ref()
        }

        pub fn current(&mut self) -> MediaState {
            let Some(manager) = self.manager() else {
                return MediaState::default();
            };
            let Ok(sessions) = manager.GetSessions() else {
                self.manager = None;
                return MediaState::default();
            };
            let mut best = MediaState::default();
            for session in &sessions {
                let Ok(info) = session.GetPlaybackInfo() else {
                    continue;
                };
                if info.PlaybackStatus().ok() != Some(Status::Playing) {
                    continue;
                }
                let kind = info
                    .PlaybackType()
                    .and_then(|r| r.Value())
                    .ok()
                    .and_then(|t| match t {
                        MediaPlaybackType::Video => Some("video"),
                        MediaPlaybackType::Music => Some("music"),
                        _ => None,
                    });
                let app = session
                    .SourceAppUserModelId()
                    .map(|s| s.to_string())
                    .unwrap_or_default();
                let state = MediaState {
                    playing: true,
                    kind,
                    app,
                };
                // Если играет несколько, видео важнее.
                if !best.playing || state.kind == Some("video") {
                    best = state;
                }
            }
            best
        }
    }
}

#[cfg(not(windows))]
mod platform {
    use super::MediaState;

    pub struct Source;

    impl Source {
        pub fn new() -> Self {
            Self
        }

        pub fn current(&mut self) -> MediaState {
            MediaState::default()
        }
    }
}
