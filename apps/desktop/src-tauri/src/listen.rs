//! Системный звук для подпевания, без микрофона: кот слышит то, что играет компьютер.
//!  - Windows: WASAPI loopback, разрешений не нужно. Сначала без звука самого Хэппи
//!    (loopback.rs), на старых Windows — весь звук устройства (через cpal).
//!  - macOS 13+: ScreenCaptureKit; система один раз спросит разрешение
//!    «Запись экрана и системного звука».
//!  - Linux: монитор звуковой карты PulseAudio/PipeWire.
//!
//! Звук сводим в моно и шлём окну кота кусками примерно по 40 мс через канал Tauri.
//! Кусок — это частота дискретизации (u32) и отсчёты f32, всё little-endian.

use std::sync::Mutex;

use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::State;

/// Сколько отсчётов в одном куске.
const CHUNK: usize = 2048;

/// Сводит звук в моно и режет на куски по CHUNK отсчётов.
#[derive(Default)]
struct Mixer {
    rate: u32,
    buf: Vec<f32>,
}

impl Mixer {
    /// Частота сменилась (другое устройство): недособранный кусок выбрасываем.
    fn set_rate(&mut self, rate: u32) {
        if rate != self.rate {
            self.rate = rate;
            self.buf.clear();
        }
    }

    /// `data` — кадры подряд, в каждом `channels` отсчётов.
    fn push(&mut self, data: &[f32], channels: usize, mut emit: impl FnMut(Vec<u8>)) {
        let ch = channels.max(1);
        for frame in data.chunks_exact(ch) {
            self.buf.push(frame.iter().sum::<f32>() / ch as f32);
            if self.buf.len() == CHUNK {
                let mut bytes = Vec::with_capacity(4 + CHUNK * 4);
                bytes.extend_from_slice(&self.rate.to_le_bytes());
                for s in self.buf.drain(..) {
                    bytes.extend_from_slice(&s.to_le_bytes());
                }
                emit(bytes);
            }
        }
    }
}

/// Куда отдаём звук: в окно кота.
pub struct Sink {
    mixer: Mixer,
    channel: Option<Channel<InvokeResponseBody>>,
}

impl Sink {
    fn new(channel: Channel<InvokeResponseBody>) -> Self {
        Self {
            mixer: Mixer::default(),
            channel: Some(channel),
        }
    }

    /// Приёмник, который всё выбрасывает.
    #[allow(dead_code)]
    fn silent() -> Self {
        Self {
            mixer: Mixer::default(),
            channel: None,
        }
    }

    #[allow(dead_code)]
    fn set_rate(&mut self, rate: u32) {
        self.mixer.set_rate(rate);
    }

    #[allow(dead_code)]
    fn push(&mut self, data: &[f32], channels: usize) {
        let channel = &self.channel;
        self.mixer.push(data, channels, |bytes| {
            if let Some(channel) = channel {
                let _ = channel.send(InvokeResponseBody::Raw(bytes));
            }
        });
    }
}

/// Запущенный захват. Остановится, когда его выбросят.
pub struct Handle(Option<Box<dyn FnOnce() + Send>>);

impl Handle {
    #[allow(dead_code)]
    fn new(stop: impl FnOnce() + Send + 'static) -> Self {
        Self(Some(Box::new(stop)))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if let Some(stop) = self.0.take() {
            stop();
        }
    }
}

#[derive(Default)]
pub struct Listening(Mutex<Option<Handle>>);

/// Начать слушать системный звук. Возвращает, слышно ли в нём самого кота (тогда, пока он
/// мяукает, фронтенд не слушает). Ошибка — понятный человеку текст.
#[tauri::command]
pub async fn start_listening(
    state: State<'_, Listening>,
    on_audio: Channel<InvokeResponseBody>,
) -> Result<bool, String> {
    stop(&state);
    let sink = Sink::new(on_audio);
    let (handle, hears_self) = tauri::async_runtime::spawn_blocking(move || start(sink))
        .await
        .map_err(|e| e.to_string())??;
    *state.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(handle);
    Ok(hears_self)
}

fn start(sink: Sink) -> Result<(Handle, bool), String> {
    #[cfg(windows)]
    let sink = match loopback::start(sink) {
        Ok(handle) => return Ok((handle, false)),
        Err((e, sink)) => {
            eprintln!("захват без собственного звука недоступен: {e}");
            sink
        }
    };
    // На macOS ScreenCaptureKit тоже исключает наш звук, но через потомков WebKit это не
    // проверено, поэтому там считаем, что себя слышно.
    backend::start(sink).map(|handle| (handle, true))
}

#[tauri::command]
pub fn stop_listening(state: State<'_, Listening>) {
    stop(&state);
}

fn stop(state: &Listening) {
    let old = state.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    drop(old);
}

#[cfg(windows)]
#[path = "loopback.rs"]
mod loopback;

#[cfg(windows)]
mod backend {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc::{self, RecvTimeoutError};
    use std::sync::{Arc, Mutex};
    use std::thread;
    use std::time::Duration;

    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::SampleFormat;

    use super::{Handle, Sink};

    type Shared = Arc<Mutex<Sink>>;

    /// Как часто проверяем, не сменилось ли устройство вывода (наушники вместо колонок).
    const CHECK: Duration = Duration::from_secs(2);

    pub fn start(sink: Sink) -> Result<Handle, String> {
        let sink: Shared = Arc::new(Mutex::new(sink));
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        thread::Builder::new()
            .name("happymeow-listen".into())
            .spawn(move || {
                let mut ready = Some(ready_tx);
                loop {
                    let failed = Arc::new(AtomicBool::new(false));
                    match open(&sink, failed.clone()) {
                        Ok((stream, name)) => {
                            if let Some(tx) = ready.take() {
                                let _ = tx.send(Ok(()));
                            }
                            loop {
                                match stop_rx.recv_timeout(CHECK) {
                                    Err(RecvTimeoutError::Timeout) => {}
                                    _ => return,
                                }
                                if failed.load(Ordering::Relaxed) || default_name() != name {
                                    break;
                                }
                            }
                            drop(stream);
                        }
                        Err(e) => {
                            if let Some(tx) = ready.take() {
                                let _ = tx.send(Err(e));
                                return;
                            }
                            if !matches!(
                                stop_rx.recv_timeout(CHECK),
                                Err(RecvTimeoutError::Timeout)
                            ) {
                                return;
                            }
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        ready_rx
            .recv()
            .map_err(|_| "Не удалось начать слушать звук".to_string())??;
        Ok(Handle::new(move || {
            let _ = stop_tx.send(());
        }))
    }

    fn default_name() -> Option<String> {
        cpal::default_host()
            .default_output_device()
            .and_then(|d| d.name().ok())
    }

    /// Вход на устройстве вывода в cpal — это и есть WASAPI loopback.
    fn open(
        sink: &Shared,
        failed: Arc<AtomicBool>,
    ) -> Result<(cpal::Stream, Option<String>), String> {
        let device = cpal::default_host()
            .default_output_device()
            .ok_or("Не найдено устройство вывода звука")?;
        let name = device.name().ok();
        let config = device.default_output_config().map_err(|e| e.to_string())?;
        let channels = config.channels() as usize;
        sink.lock()
            .unwrap_or_else(|e| e.into_inner())
            .set_rate(config.sample_rate().0);
        let on_error = move |_| failed.store(true, Ordering::Relaxed);
        let s = sink.clone();
        let stream = match config.sample_format() {
            SampleFormat::F32 => device.build_input_stream(
                &config.into(),
                move |data: &[f32], _: &_| {
                    if let Ok(mut sink) = s.lock() {
                        sink.push(data, channels);
                    }
                },
                on_error,
                None,
            ),
            SampleFormat::I16 => device.build_input_stream(
                &config.into(),
                move |data: &[i16], _: &_| {
                    let data: Vec<f32> = data.iter().map(|v| *v as f32 / 32768.0).collect();
                    if let Ok(mut sink) = s.lock() {
                        sink.push(&data, channels);
                    }
                },
                on_error,
                None,
            ),
            other => return Err(format!("Формат звука {other} не поддерживается")),
        }
        .map_err(|e| e.to_string())?;
        stream.play().map_err(|e| e.to_string())?;
        Ok((stream, name))
    }
}

#[cfg(target_os = "linux")]
mod backend {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{mpsc, Arc};
    use std::thread;
    use std::time::Duration;

    use libpulse_binding::def::BufferAttr;
    use libpulse_binding::sample::{Format, Spec};
    use libpulse_binding::stream::Direction;
    use libpulse_simple_binding::Simple;

    use super::{Handle, Sink, CHUNK};

    const RATE: u32 = 48_000;

    fn connect() -> Result<Simple, String> {
        let spec = Spec {
            format: Format::F32le,
            rate: RATE,
            channels: 1,
        };
        let attr = BufferAttr {
            maxlength: u32::MAX,
            tlength: u32::MAX,
            prebuf: u32::MAX,
            minreq: u32::MAX,
            fragsize: (CHUNK * 4) as u32,
        };
        // Монитор устройства вывода по умолчанию: то, что сейчас играет в колонках.
        Simple::new(
            None,
            "Happymeow",
            Direction::Record,
            Some("@DEFAULT_MONITOR@"),
            "Подпевание",
            &spec,
            None,
            Some(&attr),
        )
        .map_err(|e| format!("Не удалось подключиться к звуку системы (PulseAudio/PipeWire): {e}"))
    }

    pub fn start(mut sink: Sink) -> Result<Handle, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
        let flag = stop.clone();
        thread::Builder::new()
            .name("happymeow-listen".into())
            .spawn(move || {
                sink.set_rate(RATE);
                let mut ready = Some(ready_tx);
                let mut bytes = vec![0u8; CHUNK * 4];
                let mut samples = Vec::with_capacity(CHUNK);
                while !flag.load(Ordering::Relaxed) {
                    let simple = match connect() {
                        Ok(s) => s,
                        Err(e) => {
                            if let Some(tx) = ready.take() {
                                let _ = tx.send(Err(e));
                                return;
                            }
                            thread::sleep(Duration::from_secs(2));
                            continue;
                        }
                    };
                    if let Some(tx) = ready.take() {
                        let _ = tx.send(Ok(()));
                    }
                    // Монитор отдаёт звук без остановки (и тишину тоже), так что флаг
                    // остановки проверяем часто.
                    while !flag.load(Ordering::Relaxed) {
                        if simple.read(&mut bytes).is_err() {
                            break;
                        }
                        samples.clear();
                        samples.extend(
                            bytes
                                .chunks_exact(4)
                                .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])),
                        );
                        sink.push(&samples, 1);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        ready_rx
            .recv()
            .map_err(|_| "Не удалось начать слушать звук".to_string())??;
        Ok(Handle::new(move || stop.store(true, Ordering::Relaxed)))
    }
}

#[cfg(target_os = "macos")]
mod backend {
    use std::ptr::NonNull;
    use std::sync::{mpsc, Mutex};
    use std::time::Duration;

    use block2::RcBlock;
    use dispatch2::{DispatchQueue, DispatchRetained};
    use objc2::rc::Retained;
    use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{available, define_class, msg_send, AllocAnyThread, DefinedClass};
    use objc2_core_media::{CMSampleBuffer, CMTime};
    use objc2_foundation::{NSArray, NSError};
    use objc2_screen_capture_kit::{
        SCContentFilter, SCShareableContent, SCStream, SCStreamConfiguration, SCStreamOutput,
        SCStreamOutputType,
    };

    use super::{Handle, Sink};

    const RATE: u32 = 48_000;

    const PERMISSION: &str = "Разрешите Хэппи «Запись экрана и системного звука»: Системные \
        настройки → Конфиденциальность и безопасность. Потом перезапустите Хэппи.";

    pub struct Ivars {
        sink: Mutex<Sink>,
    }

    define_class!(
        // SAFETY: NSObject можно наследовать, Drop не переопределяем.
        #[unsafe(super(NSObject))]
        #[name = "HappymeowAudioOutput"]
        #[ivars = Ivars]
        pub struct Output;

        unsafe impl NSObjectProtocol for Output {}

        unsafe impl SCStreamOutput for Output {
            #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
            fn did_output(
                &self,
                _stream: &SCStream,
                buffer: &CMSampleBuffer,
                kind: SCStreamOutputType,
            ) {
                if kind != SCStreamOutputType::Audio {
                    return;
                }
                // Просили один канал float32, так что данные — моно отсчёты подряд.
                let Some(block) = (unsafe { buffer.data_buffer() }) else {
                    return;
                };
                let len = unsafe { block.data_length() } / 4;
                if len == 0 {
                    return;
                }
                let mut samples = vec![0f32; len];
                let Some(dest) = NonNull::new(samples.as_mut_ptr().cast()) else {
                    return;
                };
                if unsafe { block.copy_data_bytes(0, len * 4, dest) } != 0 {
                    return;
                }
                if let Ok(mut sink) = self.ivars().sink.lock() {
                    sink.push(&samples, 1);
                }
            }
        }
    );

    /// Всё, что должно жить, пока идёт захват.
    struct Running {
        stream: Retained<SCStream>,
        _output: Retained<Output>,
        _queue: DispatchRetained<DispatchQueue>,
    }

    // SAFETY: объекты ScreenCaptureKit можно использовать из любого потока.
    unsafe impl Send for Running {}

    impl Running {
        fn stop(self) {
            unsafe { self.stream.stopCaptureWithCompletionHandler(None) };
        }
    }

    pub fn start(sink: Sink) -> Result<Handle, String> {
        if !available!(macos = 13.0) {
            return Err("Подпевание системному звуку работает на macOS 13 и новее".into());
        }
        let (tx, rx) = mpsc::channel::<Result<Running, String>>();
        let sink = Mutex::new(Some(sink));
        let on_content = RcBlock::new(
            move |content: *mut SCShareableContent, _error: *mut NSError| {
                let taken = sink.lock().ok().and_then(|mut s| s.take());
                let result = match (unsafe { content.as_ref() }, taken) {
                    (Some(content), Some(sink)) => unsafe { open(content, sink) },
                    (None, _) => Err(PERMISSION.to_string()),
                    (_, None) => return,
                };
                let _ = tx.send(result);
            },
        );
        unsafe { SCShareableContent::getShareableContentWithCompletionHandler(&on_content) };
        let running = rx
            .recv_timeout(Duration::from_secs(20))
            .map_err(|_| PERMISSION.to_string())??;

        let (started_tx, started_rx) = mpsc::channel::<Result<(), String>>();
        let on_start = RcBlock::new(move |error: *mut NSError| {
            let result = match unsafe { error.as_ref() } {
                None => Ok(()),
                Some(_) => Err(PERMISSION.to_string()),
            };
            let _ = started_tx.send(result);
        });
        unsafe {
            running
                .stream
                .startCaptureWithCompletionHandler(Some(&on_start))
        };
        started_rx
            .recv_timeout(Duration::from_secs(20))
            .map_err(|_| PERMISSION.to_string())??;

        Ok(Handle::new(move || running.stop()))
    }

    unsafe fn open(content: &SCShareableContent, mut sink: Sink) -> Result<Running, String> {
        let display = content
            .displays()
            .firstObject()
            .ok_or("Не найден экран для захвата звука")?;
        let filter = SCContentFilter::initWithDisplay_excludingWindows(
            SCContentFilter::alloc(),
            &display,
            &NSArray::new(),
        );
        let config = SCStreamConfiguration::new();
        config.setCapturesAudio(true);
        config.setExcludesCurrentProcessAudio(true);
        config.setSampleRate(RATE as _);
        config.setChannelCount(1);
        // Картинка нам не нужна: самый маленький кадр и раз в секунду.
        config.setWidth(2);
        config.setHeight(2);
        config.setMinimumFrameInterval(CMTime::new(1, 1));

        sink.set_rate(RATE);
        let output = Output::alloc().set_ivars(Ivars {
            sink: Mutex::new(sink),
        });
        let output: Retained<Output> = msg_send![super(output), init];
        let stream = SCStream::initWithFilter_configuration_delegate(
            SCStream::alloc(),
            &filter,
            &config,
            None,
        );
        let queue = DispatchQueue::new("ru.happymeow.listen", None);
        let proto = ProtocolObject::from_ref(&*output);
        stream
            .addStreamOutput_type_sampleHandlerQueue_error(
                proto,
                SCStreamOutputType::Audio,
                Some(&queue),
            )
            .map_err(|e| e.localizedDescription().to_string())?;
        // Кадры экрана тоже принимаем (и выбрасываем), иначе система ругается в лог.
        let _ = stream.addStreamOutput_type_sampleHandlerQueue_error(
            proto,
            SCStreamOutputType::Screen,
            Some(&queue),
        );
        Ok(Running {
            stream,
            _output: output,
            _queue: queue,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn decode(bytes: &[u8]) -> (u32, Vec<f32>) {
        let rate = u32::from_le_bytes(bytes[..4].try_into().unwrap());
        let samples = bytes[4..]
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes(b.try_into().unwrap()))
            .collect();
        (rate, samples)
    }

    #[test]
    fn mixes_to_mono_in_chunks() {
        let mut m = Mixer::default();
        m.set_rate(44_100);
        let stereo: Vec<f32> = (0..CHUNK * 3).flat_map(|_| [1.0, 0.0]).collect();
        let mut out = Vec::new();
        m.push(&stereo, 2, |b| out.push(decode(&b)));
        assert_eq!(out.len(), 3);
        assert!(out
            .iter()
            .all(|(rate, s)| *rate == 44_100 && s.len() == CHUNK));
        assert!(out[0].1.iter().all(|v| (*v - 0.5).abs() < 1e-6));
    }

    #[test]
    fn rate_change_drops_partial_chunk() {
        let mut m = Mixer::default();
        m.set_rate(48_000);
        let mut out = Vec::new();
        m.push(&vec![0.1; CHUNK / 2], 1, |b| out.push(decode(&b)));
        m.set_rate(44_100);
        m.push(&vec![0.2; CHUNK], 1, |b| out.push(decode(&b)));
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].0, 44_100);
        assert!(out[0].1.iter().all(|v| (*v - 0.2).abs() < 1e-6));
    }
}
