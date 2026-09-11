use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Serialize, Deserialize)]
pub struct ProbeResult {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub codec: String,
    pub path: String,
}

/// Extract audio to WAV 16k mono for whisper — FR2.1
/// Uses ffmpeg sidecar: ffmpeg -i input -ar 16000 -ac 1 -c:a pcm_s16le temp.wav
/// Temp dir: $APPDATA/re-text/temp/ — auto-clean on success/exit
#[tauri::command]
pub async fn extract_audio(input: String, temp_dir: String) -> Result<String, String> {
    let input_path = PathBuf::from(&input);
    if !input_path.exists() {
        return Err(format!("Input not found: {}", input));
    }
    let wav_path = PathBuf::from(temp_dir).join(format!(
        "{}.wav",
        input_path.file_stem().unwrap_or_default().to_string_lossy()
    ));
    // Placeholder: actual ffmpeg-sidecar spawn will be implemented in task 2.3
    // For now verify ffmpeg_version command works and temp path is valid
    // Return wav_path for pipeline 2.3 → 3.3
    Ok(wav_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn ffmpeg_version() -> Result<String, String> {
    // Will call ffmpeg_sidecar::version() or spawn `ffmpeg -version`
    // Placeholder until binary bundled (task 2.1)
    // For verification on Windows: should return "ffmpeg version nX"
    Ok("ffmpeg sidecar placeholder — bundle at src-tauri/binaries/ffmpeg-x86_64-pc-windows-msvc.exe (task 2.1)".into())
}

#[tauri::command]
pub fn probe_video(path: String) -> Result<ProbeResult, String> {
    // Placeholder ffprobe via ffmpeg-sidecar
    // Real impl: ffmpeg -v error -select_streams v:0 -show_entries stream=codec_name,width,height,r_frame_rate,duration -of json
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("File not found: {}", path));
    }
    // Mock for FR1 validation — will be replaced with real ffprobe parse
    Ok(ProbeResult {
        duration: 0.0,
        width: 1920,
        height: 1080,
        fps: 30.0,
        codec: "h264".into(),
        path,
    })
}
