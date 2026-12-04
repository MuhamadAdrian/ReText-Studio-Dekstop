use serde::Deserialize;
use serde_json::json;
use tauri::{AppHandle, Manager, Runtime, State};

pub struct AndroidMedia<R: Runtime>(tauri::plugin::PluginHandle<R>);

pub fn init<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("android-media")
        .setup(|app, api| {
            let handle = api.register_android_plugin("com.retext.studio", "MediaPlugin")?;
            app.manage(AndroidMedia(handle));
            Ok(())
        })
        .build()
}

#[derive(Deserialize, serde::Serialize)]
pub struct Probe {
    path: String,
    title: String,
    duration: f64,
    width: u32,
    height: u32,
    fps: f64,
    codec: String,
}

#[tauri::command]
pub async fn probe_video(app: AppHandle, path: String) -> Result<Probe, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let result: Probe = app
            .state::<AndroidMedia<tauri::Wry>>()
            .0
            .run_mobile_plugin("probe", json!({ "path": path }))
            .map_err(|e| e.to_string())?;
        app.asset_protocol_scope()
            .allow_file(&result.path)
            .map_err(|e| e.to_string())?;
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Deserialize)]
struct PathResult {
    path: String,
}

#[tauri::command]
pub async fn extract_audio(
    app: AppHandle,
    input: String,
    temp_dir: String,
) -> Result<String, String> {
    let _ = temp_dir;
    tauri::async_runtime::spawn_blocking(move || {
        let result: PathResult = app
            .state::<AndroidMedia<tauri::Wry>>()
            .0
            .run_mobile_plugin("extract", json!({ "path": input }))
            .map_err(|e| e.to_string())?;
        Ok(result.path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn encode_subtitles(
    app: AppHandle,
    input: String,
    output: String,
    job: String,
    durations: Vec<f64>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<AndroidMedia<tauri::Wry>>()
            .0
            .run_mobile_plugin::<serde_json::Value>(
                "export",
                json!({ "input": input, "output": output, "job": job, "durations": durations }),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_android_download(
    media: State<'_, AndroidMedia<tauri::Wry>>,
    name: String,
    text: String,
) -> Result<(), String> {
    media
        .0
        .run_mobile_plugin::<serde_json::Value>("saveText", json!({ "name": name, "text": text }))
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn android_waveform(app: AppHandle, input: String) -> Result<Vec<f32>, String> {
    let path = extract_audio(app, input, String::new()).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            const COLUMNS: usize = 1200;
            let mut reader = hound::WavReader::open(&path).map_err(|e| e.to_string())?;
            let count = reader.duration().max(1) as usize;
            let mut peaks = vec![0.0_f32; COLUMNS];
            for (index, sample) in reader.samples::<i16>().enumerate() {
                let amplitude = f32::from(sample.map_err(|e| e.to_string())?).abs();
                let column = (index * COLUMNS / count).min(COLUMNS - 1);
                peaks[column] = peaks[column].max(amplitude);
            }
            let max = peaks.iter().copied().fold(1.0_f32, f32::max);
            for peak in &mut peaks {
                *peak /= max;
            }
            Ok(peaks)
        })();
        let _ = std::fs::remove_file(path);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
