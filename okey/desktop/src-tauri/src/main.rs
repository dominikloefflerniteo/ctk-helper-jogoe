#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::error::Error;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use base64::Engine;
use jpeg_encoder::{ColorType, Encoder};
use serde::Serialize;
use tauri::{Emitter, Manager, State};
use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::InternalCaptureControl;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_capture::window::Window;

type CaptureError = Box<dyn Error + Send + Sync>;
type CaptureSession = CaptureControl<FrameCapture, CaptureError>;

#[derive(Default)]
struct AppState {
    capture: Arc<Mutex<Option<CaptureSession>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowEntry {
    id: String,
    title: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CapturedFrame {
    width: u32,
    height: u32,
    jpeg_base64: String,
}

struct FrameCapture {
    app: tauri::AppHandle,
    scratch: Vec<u8>,
}

impl GraphicsCaptureApiHandler for FrameCapture {
    type Flags = tauri::AppHandle;
    type Error = CaptureError;

    fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            app: ctx.flags,
            scratch: Vec::new(),
        })
    }

    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let mut buffer = frame.buffer()?;
        let width = buffer.width();
        let height = buffer.height();
        let rgba = buffer.as_nopadding_buffer(&mut self.scratch);
        let payload = encode_jpeg(rgba, width, height)?;
        self.app.emit("capture-frame", payload)?;
        Ok(())
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        self.app.emit("capture-window-closed", ())?;
        Ok(())
    }
}

fn encode_jpeg(rgba: &[u8], width: u32, height: u32) -> Result<CapturedFrame, CaptureError> {
    if width == 0 || height == 0 {
        return Err("captured frame has empty dimensions".into());
    }

    let pixel_count = (width as usize)
        .checked_mul(height as usize)
        .ok_or("captured frame dimensions overflow")?;
    let source_len = pixel_count
        .checked_mul(4)
        .ok_or("captured frame is too large")?;
    if rgba.len() < source_len {
        return Err("captured frame buffer is shorter than its dimensions".into());
    }

    let scale = (1280.0 / f64::from(width))
        .min(720.0 / f64::from(height))
        .min(1.0);
    let output_width = (f64::from(width) * scale).round().max(1.0) as u32;
    let output_height = (f64::from(height) * scale).round().max(1.0) as u32;
    let output_pixels = (output_width as usize)
        .checked_mul(output_height as usize)
        .ok_or("preview dimensions overflow")?;
    let mut rgb = Vec::with_capacity(
        output_pixels
            .checked_mul(3)
            .ok_or("preview frame is too large")?,
    );

    for y in 0..output_height {
        let source_y = (u64::from(y) * u64::from(height) / u64::from(output_height)) as usize;
        for x in 0..output_width {
            let source_x = (u64::from(x) * u64::from(width) / u64::from(output_width)) as usize;
            let source_index = (source_y * width as usize + source_x) * 4;
            rgb.extend_from_slice(&rgba[source_index..source_index + 3]);
        }
    }

    let jpeg_width = u16::try_from(output_width).map_err(|_| "preview is too wide to encode")?;
    let jpeg_height = u16::try_from(output_height).map_err(|_| "preview is too tall to encode")?;
    let mut jpeg = Vec::new();
    Encoder::new(&mut jpeg, 65).encode(&rgb, jpeg_width, jpeg_height, ColorType::Rgb)?;
    Ok(CapturedFrame {
        width: output_width,
        height: output_height,
        jpeg_base64: base64::engine::general_purpose::STANDARD.encode(jpeg),
    })
}

#[tauri::command]
fn list_windows() -> Result<Vec<WindowEntry>, String> {
    let windows = Window::enumerate().map_err(|error| error.to_string())?;
    let mut entries = Vec::new();

    for window in windows {
        let title = window.title().map_err(|error| error.to_string())?;
        if title.trim().is_empty() || title.contains("Okey Desktop") {
            continue;
        }

        entries.push(WindowEntry {
            id: format!("{:x}", window.as_raw_hwnd() as usize),
            title,
        });
    }

    entries.sort_by(|left, right| left.title.to_lowercase().cmp(&right.title.to_lowercase()));
    Ok(entries)
}

#[tauri::command]
fn start_capture(window_id: String, state: State<'_, AppState>, app: tauri::AppHandle) -> Result<(), String> {
    let hwnd = usize::from_str_radix(&window_id, 16)
        .map_err(|_| "the selected window handle is invalid".to_string())?;
    let window = Window::enumerate()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|window| window.as_raw_hwnd() as usize == hwnd)
        .ok_or_else(|| "the selected window is no longer available".to_string())?;
    if window
        .title()
        .map_err(|error| error.to_string())?
        .contains("Okey Desktop")
    {
        return Err("select the Metin2 client window, not Okey Desktop".to_string());
    }

    let capture_state = Arc::clone(&state.capture);
    let mut session = capture_state
        .lock()
        .map_err(|_| "capture state is unavailable".to_string())?;

    if session.as_ref().is_some_and(|capture| !capture.is_finished()) {
        return Err("a capture session is already running".to_string());
    }

    if let Some(finished) = session.take() {
        finished.wait().map_err(|error| error.to_string())?;
    }

    let settings = Settings::new(
        window,
        CursorCaptureSettings::WithoutCursor,
        DrawBorderSettings::WithoutBorder,
        SecondaryWindowSettings::Exclude,
        MinimumUpdateIntervalSettings::Custom(Duration::from_millis(250)),
        DirtyRegionSettings::Default,
        ColorFormat::Rgba8,
        app.clone(),
    );

    let capture = FrameCapture::start_free_threaded(settings).map_err(|error| error.to_string())?;
    *session = Some(capture);
    drop(session);

    thread::spawn(move || monitor_capture(app, capture_state));
    Ok(())
}

#[tauri::command]
fn stop_capture(state: State<'_, AppState>, app: tauri::AppHandle) -> Result<(), String> {
    let capture = {
        let mut session = state
            .capture
            .lock()
            .map_err(|_| "capture state is unavailable".to_string())?;
        session.take()
    };

    if let Some(capture) = capture {
        capture.stop().map_err(|error| error.to_string())?;
    }

    app.emit("capture-stopped", ())
        .map_err(|error| error.to_string())
}

fn stop_on_exit(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };

    let capture = match state.capture.lock() {
        Ok(mut session) => session.take(),
        Err(error) => {
            eprintln!("could not stop capture before exit: {error}");
            return;
        }
    };

    if let Some(capture) = capture {
        if let Err(error) = capture.stop() {
            eprintln!("could not stop capture before exit: {error}");
        }
    }
}

fn monitor_capture(app: tauri::AppHandle, capture_state: Arc<Mutex<Option<CaptureSession>>>) {
    loop {
        thread::sleep(Duration::from_millis(150));
        let finished = match capture_state.lock() {
            Ok(mut session) => match session.as_ref() {
                Some(capture) if capture.is_finished() => session.take(),
                Some(_) => None,
                None => return,
            },
            Err(error) => {
                eprintln!("could not monitor capture state: {error}");
                return;
            }
        };

        let Some(capture) = finished else {
            continue;
        };

        match capture.wait() {
            Ok(()) => {
                if let Err(error) = app.emit("capture-stopped", ()) {
                    eprintln!("could not report capture stop: {error}");
                }
            }
            Err(error) => {
                if let Err(emit_error) = app.emit("capture-error", error.to_string()) {
                    eprintln!("could not report capture error: {emit_error}");
                }
            }
        }
        return;
    }
}

fn main() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            list_windows,
            start_capture,
            stop_capture
        ])
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                stop_on_exit(window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("failed to run Okey Desktop");
}

#[cfg(test)]
mod tests {
    use super::encode_jpeg;

    #[test]
    fn encodes_a_preview_in_memory() {
        let rgba = [
            255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255,
        ];
        let frame = encode_jpeg(&rgba, 2, 2).expect("encode a 2x2 frame");

        assert_eq!((frame.width, frame.height), (2, 2));
        assert!(frame.jpeg_base64.starts_with("/9j/"));
    }

    #[test]
    fn rejects_incomplete_frame_buffers() {
        assert!(encode_jpeg(&[0; 8], 2, 2).is_err());
    }
}
