//! Звук компьютера без звука самого Хэппи (Windows 10 2004 и новее): WASAPI отдаёт всё, что
//! играет, кроме браузерного процесса WebView2 и его потомков: оттуда звучит кот. Так он может
//! петь без остановки и не слышать себя. Исключить наш собственный процесс мало: Windows не
//! считает WebView2 частью его дерева (проверено). От устройства вывода захват не зависит.

use std::mem::ManuallyDrop;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::thread;
use std::time::Duration;

use windows::core::{implement, IUnknown, Interface, HRESULT};
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_FAILED};
use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation,
    IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK, AUDIOCLIENT_ACTIVATION_PARAMS,
    AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
    AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS, PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
    VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::{
    PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
};
use windows::Win32::System::Com::{CoInitializeEx, BLOB, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;

use super::{Handle, Sink};

const RATE: u32 = 48_000;
const CHANNELS: u16 = 2;
const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;

#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Done(Sender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Done_Impl {
    fn ActivateCompleted(
        &self,
        _op: windows::core::Ref<'_, IActivateAudioInterfaceAsyncOperation>,
    ) -> windows::core::Result<()> {
        let _ = self.0.send(());
        Ok(())
    }
}

/// Событие Windows, закрывается само.
struct Event(HANDLE);

impl Drop for Event {
    fn drop(&mut self) {
        // SAFETY: дескриптор создан нами и больше нигде не закрывается.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

pub fn start(sink: Sink) -> Result<Handle, (String, Sink)> {
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), (String, Sink)>>();
    let (stop_tx, stop_rx) = mpsc::channel::<()>();
    let (sink_tx, sink_rx) = mpsc::channel::<Sink>();
    let _ = sink_tx.send(sink);
    let spawned = thread::Builder::new()
        .name("happymeow-loopback".into())
        .spawn(move || {
            let Ok(mut sink) = sink_rx.recv() else {
                return;
            };
            // SAFETY: COM этого потока инициализируем здесь и живём до конца процесса или потока.
            let opened = unsafe { open() };
            match opened {
                Ok((client, capture, event)) => {
                    let _ = ready_tx.send(Ok(()));
                    sink.set_rate(RATE);
                    unsafe { pump(&capture, &event, &mut sink, &stop_rx) };
                    let _ = unsafe { client.Stop() };
                }
                Err(e) => {
                    let _ = ready_tx.send(Err((e, sink)));
                }
            }
        });
    if spawned.is_err() {
        // Sink ушёл в замыкание; такого на практике не бывает, и пробовать дальше не с чем.
        return Err(("Не удалось запустить поток захвата".into(), Sink::silent()));
    }
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Handle::new(move || {
            let _ = stop_tx.send(());
        })),
        Ok(Err(e)) => Err(e),
        Err(_) => Err(("Захват звука завершился".into(), Sink::silent())),
    }
}

/// Браузерный процесс WebView2 — прямой потомок нашего.
unsafe fn browser_pid() -> Option<u32> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if snap == INVALID_HANDLE_VALUE {
        return None;
    }
    let mut entry: PROCESSENTRY32W = std::mem::zeroed();
    entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
    let mut found = None;
    let mut more = Process32FirstW(snap, &mut entry) != 0;
    while more && found.is_none() {
        let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(0);
        let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
        if entry.th32ParentProcessID == std::process::id()
            && name.eq_ignore_ascii_case("msedgewebview2.exe")
        {
            found = Some(entry.th32ProcessID);
        }
        more = Process32NextW(snap, &mut entry) != 0;
    }
    CloseHandle(snap);
    found
}

unsafe fn open() -> Result<(IAudioClient, IAudioCaptureClient, Event), String> {
    let text = |e: windows::core::Error| e.to_string();
    let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
    let mut params = AUDIOCLIENT_ACTIVATION_PARAMS {
        ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
        Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
            ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                TargetProcessId: browser_pid().ok_or("Не найден процесс WebView2")?,
                ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            },
        },
    };
    // Деструктор PROPVARIANT освободил бы наш указатель через COM, поэтому ManuallyDrop.
    let prop = ManuallyDrop::new(PROPVARIANT {
        Anonymous: PROPVARIANT_0 {
            Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                vt: VT_BLOB,
                wReserved1: 0,
                wReserved2: 0,
                wReserved3: 0,
                Anonymous: PROPVARIANT_0_0_0 {
                    blob: BLOB {
                        cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                        pBlobData: (&raw mut params).cast(),
                    },
                },
            }),
        },
    });
    let (tx, rx) = mpsc::channel();
    let handler: IActivateAudioInterfaceCompletionHandler = Done(tx).into();
    let op = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        &IAudioClient::IID,
        Some(&*prop),
        &handler,
    )
    .map_err(text)?;
    rx.recv_timeout(Duration::from_secs(5))
        .map_err(|_| "Захват звука не ответил".to_string())?;
    let mut hr = HRESULT(0);
    let mut unknown: Option<IUnknown> = None;
    op.GetActivateResult(&mut hr, &mut unknown).map_err(text)?;
    hr.ok().map_err(text)?;
    let client: IAudioClient = unknown
        .ok_or("Захват звука не создан")?
        .cast()
        .map_err(text)?;
    let align = CHANNELS * 4;
    let format = WAVEFORMATEX {
        wFormatTag: WAVE_FORMAT_IEEE_FLOAT,
        nChannels: CHANNELS,
        nSamplesPerSec: RATE,
        nAvgBytesPerSec: RATE * align as u32,
        nBlockAlign: align,
        wBitsPerSample: 32,
        cbSize: 0,
    };
    client
        .Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
            200_000, // 20 мс в единицах по 100 нс
            0,
            &format,
            None,
        )
        .map_err(text)?;
    let event = Event(CreateEventW(None, false, false, None).map_err(text)?);
    client.SetEventHandle(event.0).map_err(text)?;
    let capture: IAudioCaptureClient = client.GetService().map_err(text)?;
    client.Start().map_err(text)?;
    Ok((client, capture, event))
}

unsafe fn pump(capture: &IAudioCaptureClient, event: &Event, sink: &mut Sink, stop: &Receiver<()>) {
    let channels = CHANNELS as usize;
    let mut silence: Vec<f32> = Vec::new();
    loop {
        if !matches!(stop.try_recv(), Err(TryRecvError::Empty)) {
            return;
        }
        if WaitForSingleObject(event.0, 200) == WAIT_FAILED {
            return;
        }
        while matches!(capture.GetNextPacketSize(), Ok(n) if n > 0) {
            let mut data = std::ptr::null_mut();
            let mut frames = 0u32;
            let mut flags = 0u32;
            if capture
                .GetBuffer(&mut data, &mut frames, &mut flags, None, None)
                .is_err()
            {
                return;
            }
            let len = frames as usize * channels;
            if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                silence.resize(len, 0.0);
                sink.push(&silence[..len], channels);
            } else {
                sink.push(std::slice::from_raw_parts(data.cast(), len), channels);
            }
            if capture.ReleaseBuffer(frames).is_err() {
                return;
            }
        }
    }
}
