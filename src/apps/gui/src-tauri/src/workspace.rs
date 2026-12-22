use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::Mutex};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

const MODULES: [&str; 8] = [
    "pitch",
    "f0",
    "index",
    "performance",
    "logs",
    "spectrogram",
    "buffers",
    "waveform",
];

#[derive(Default)]
pub struct Opening(Mutex<HashSet<String>>);
struct OpenGuard<'a>(&'a Opening, String);
impl Drop for OpenGuard<'_> {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().remove(&self.1);
    }
}

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Placement {
    x: i32,
    y: i32,
    width: f64,
    height: f64,
}

#[derive(Serialize)]
pub struct ModuleWindow {
    module: String,
    placement: Option<Placement>,
}

fn label(module: &str) -> Result<String, String> {
    MODULES
        .contains(&module)
        .then(|| format!("live-{module}"))
        .ok_or_else(|| "unknown debug module".into())
}

fn can_control(window: &WebviewWindow, target: &str) -> Result<(), String> {
    if window.label() == "main" || window.label() == target {
        Ok(())
    } else {
        Err("this window cannot control the requested module".into())
    }
}

fn on_monitor(saved: Placement, monitor: &tauri::window::Monitor) -> bool {
    let p = monitor.position();
    let size = monitor.size();
    let x = i64::from(saved.x) + 40;
    let y = i64::from(saved.y) + 20;
    x >= i64::from(p.x)
        && x < i64::from(p.x) + i64::from(size.width)
        && y >= i64::from(p.y)
        && y < i64::from(p.y) + i64::from(size.height)
}

fn initial(window: &WebviewWindow, module: &str) -> Option<Placement> {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten())?;
    let index = MODULES.iter().position(|id| *id == module)?;
    let area = monitor.work_area();
    let columns = (f64::from(area.size.width) / (480.0 * monitor.scale_factor()))
        .floor()
        .clamp(1.0, 4.0) as usize;
    let rows = MODULES.len().div_ceil(columns);
    Some(Placement {
        x: area.position.x + (area.size.width as usize * (index % columns) / columns) as i32,
        y: area.position.y + (area.size.height as usize * (index / columns) / rows) as i32,
        width: 480.0,
        height: (f64::from(area.size.height) / (rows as f64 * monitor.scale_factor()) - 35.0)
            .clamp(230.0, 420.0),
    })
}

fn place(window: &WebviewWindow, saved: Placement) -> Result<(), String> {
    let monitors = window.available_monitors().map_err(|e| e.to_string())?;
    let primary = window.primary_monitor().map_err(|e| e.to_string())?;
    let selected = monitors
        .iter()
        .find(|monitor| on_monitor(saved, monitor))
        .or(primary.as_ref())
        .or(monitors.first());
    let Some(monitor) = selected else {
        return Ok(());
    };
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let width = (saved.width.clamp(310.0, 1800.0) * scale).min(f64::from(area.size.width)) as u32;
    let height =
        (saved.height.clamp(230.0, 1300.0) * scale).min(f64::from(area.size.height)) as u32;
    let x = saved.x.clamp(
        area.position.x,
        area.position
            .x
            .saturating_add(area.size.width.saturating_sub(width) as i32),
    );
    let y = saved.y.clamp(
        area.position.y,
        area.position
            .y
            .saturating_add(area.size.height.saturating_sub(height) as i32),
    );
    window
        .set_size(PhysicalSize::new(width, height))
        .map_err(|e| e.to_string())?;
    window
        .set_position(PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_module(
    app: AppHandle,
    window: WebviewWindow,
    module: String,
    title: String,
    placement: Option<Placement>,
    pinned: bool,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("open modules from the main window".into());
    }
    let target = label(&module)?;
    let opening = app.state::<Opening>();
    if !opening.0.lock().unwrap().insert(target.clone()) {
        return Ok(());
    }
    let _guard = OpenGuard(&opening, target.clone());
    if let Some(current) = app.get_webview_window(&target) {
        let _ = current.unminimize();
        current.show().map_err(|e| e.to_string())?;
        return current.set_focus().map_err(|e| e.to_string());
    }
    let init = format!("window.__RVC_LIVE_MODULE__ = '{}';", module);
    let next = WebviewWindowBuilder::new(&app, &target, WebviewUrl::App("index.html".into()))
        .title(
            title
                .chars()
                .filter(|ch| !ch.is_control())
                .take(90)
                .collect::<String>(),
        )
        .inner_size(480.0, 320.0)
        .min_inner_size(310.0, 230.0)
        .always_on_top(pinned)
        .transparent(cfg!(windows))
        .visible(false)
        .initialization_script(&init)
        .build()
        .map_err(|e| e.to_string())?;
    if let Some(saved) = placement.or_else(|| initial(&window, &module)) {
        let _ = place(&next, saved);
    }
    if let Err(error) = next.show() {
        let _ = next.destroy();
        return Err(error.to_string());
    }
    Ok(())
}

#[tauri::command]
pub fn close_module(app: AppHandle, window: WebviewWindow, module: String) -> Result<(), String> {
    let target = label(&module)?;
    can_control(&window, &target)?;
    if let Some(next) = app.get_webview_window(&target) {
        next.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn configure_module(
    app: AppHandle,
    window: WebviewWindow,
    module: String,
    pinned: bool,
    reset: bool,
    placement: Option<Placement>,
) -> Result<(), String> {
    let target = label(&module)?;
    can_control(&window, &target)?;
    if let Some(next) = app.get_webview_window(&target) {
        next.set_always_on_top(pinned).map_err(|e| e.to_string())?;
        if reset && let Some(saved) = placement.or_else(|| initial(&window, &module)) {
            next.unminimize().map_err(|e| e.to_string())?;
            place(&next, saved)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn module_windows(app: AppHandle, window: WebviewWindow) -> Result<Vec<ModuleWindow>, String> {
    if window.label() != "main" {
        return Err("the window list belongs to the main window".into());
    }
    Ok(MODULES
        .into_iter()
        .filter_map(|module| {
            let window = app.get_webview_window(&format!("live-{module}"))?;
            let placement = (|| {
                if window.is_minimized().ok()? {
                    return None;
                }
                let position = window.outer_position().ok()?;
                let scale = window.scale_factor().ok()?;
                let size = window.inner_size().ok()?.to_logical::<f64>(scale);
                let saved = Placement {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                };
                if let Ok(monitors) = window.available_monitors()
                    && !monitors.is_empty()
                    && !monitors.iter().any(|monitor| on_monitor(saved, monitor))
                {
                    let _ = place(&window, saved);
                    return None;
                }
                Some(saved)
            })();
            Some(ModuleWindow {
                module: module.into(),
                placement,
            })
        })
        .collect())
}
