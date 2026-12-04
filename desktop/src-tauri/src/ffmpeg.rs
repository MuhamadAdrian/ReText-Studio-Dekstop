use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Serialize, Deserialize)]
pub struct ProbeResult {
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub codec: String,
    pub path: String,
}

// --- helpers ---
fn parse_fps(s: &str) -> f64 {
    if s.contains('/') {
        let parts: Vec<&str> = s.split('/').collect();
        if parts.len() == 2 {
            if let (Ok(n), Ok(d)) = (parts[0].parse::<f64>(), parts[1].parse::<f64>()) {
                if d != 0.0 {
                    return n / d;
                }
            }
        }
        0.0
    } else {
        s.parse::<f64>().unwrap_or(0.0)
    }
}

fn ffprobe_path_resolved() -> PathBuf {
    // Try sidecar adjacent to exe, then PATH fallback via ffmpeg-sidecar helper
    // For Tauri dev, binary is in target/debug or in PATH (WinGet Gyan)
    let sidecar = ffmpeg_sidecar::ffprobe::ffprobe_path();
    if sidecar.exists() {
        return sidecar;
    }
    // Fallback to PATH - try ffprobe then ffprobe.exe
    ffmpeg_from_path("ffprobe")
}

fn ffmpeg_path_resolved() -> PathBuf {
    let sidecar = ffmpeg_sidecar::paths::ffmpeg_path();
    if sidecar.exists() {
        return sidecar;
    }
    ffmpeg_from_path("ffmpeg")
}

fn ffmpeg_from_path(name: &str) -> PathBuf {
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let link = PathBuf::from(local).join("Microsoft").join("WinGet").join("Links")
            .join(format!("{name}.exe"));
        if link.is_file() {
            return link;
        }
    }
    PathBuf::from(name)
}

/// Extract audio to WAV 16k mono for whisper — FR2.1
/// Uses ffmpeg sidecar: ffmpeg -y -hide_banner -loglevel error -i input -ar 16000 -ac 1 -c:a pcm_s16le temp.wav
/// Temp dir: $APPDATA/re-text/temp/ — auto-clean on success/exit (caller handles clean)
#[tauri::command]
pub async fn extract_audio(input: String, temp_dir: String) -> Result<String, String> {
    let input_path = PathBuf::from(&input);
    if !input_path.exists() {
        return Err(format!("Input not found: {}", input));
    }
    let temp_path = PathBuf::from(&temp_dir);
    std::fs::create_dir_all(&temp_path).map_err(|e| format!("Failed to create temp dir {}: {}", temp_dir, e))?;

    // Sanitize file stem for WAV name
    let stem = input_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "audio".to_string());
    // Avoid collisions - add timestamp if exists
    let mut wav_path = temp_path.join(format!("{}.wav", stem));
    if wav_path.exists() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        wav_path = temp_path.join(format!("{}_{}.wav", stem, ts));
    }

    let ffmpeg_bin = ffmpeg_path_resolved();
    // Use ffmpeg_sidecar::command for consistent sidecar resolution, but fall back to Command if needed
    // Try FfmpegCommand first
    let mut cmd = Command::new(&ffmpeg_bin);
    // Windows: hide console window
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.arg("-y")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&input)
        .arg("-ar")
        .arg("16000")
        .arg("-ac")
        .arg("1")
        .arg("-c:a")
        .arg("pcm_s16le")
        .arg(wav_path.to_str().unwrap());

    let output = cmd.output().map_err(|e| format!("Failed to spawn ffmpeg ({}): {} — is ffmpeg in PATH or sidecar at {:?}?", ffmpeg_bin.display(), e, ffmpeg_bin))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        return Err(format!("ffmpeg extract failed ({}): stderr: {} stdout: {}", output.status, stderr, stdout));
    }
    if !wav_path.exists() {
        return Err(format!("ffmpeg reported success but WAV not created at {}", wav_path.display()));
    }
    // Verify WAV is 16k mono PCM by checking file size > 0
    let meta = std::fs::metadata(&wav_path).map_err(|e| format!("WAV metadata failed: {}", e))?;
    if meta.len() < 44 {
        return Err(format!("WAV too small ({} bytes), likely ffmpeg error", meta.len()));
    }
    Ok(wav_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn ffmpeg_version() -> Result<String, String> {
    // Prefer ffmpeg_sidecar::version helper, fallback to Command
    match ffmpeg_sidecar::version::ffmpeg_version() {
        Ok(v) => Ok(v),
        Err(e) => {
            // Fallback manual
            let bin = ffmpeg_path_resolved();
            let mut cmd = Command::new(&bin);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x08000000;
                cmd.creation_flags(CREATE_NO_WINDOW);
            }
            cmd.arg("-version");
            match cmd.output() {
                Ok(o) => {
                    let s = String::from_utf8_lossy(&o.stdout);
                    if !s.is_empty() {
                        Ok(s.lines().next().unwrap_or(&s).to_string())
                    } else {
                        Err(format!("ffmpeg -version empty, err: {} — {}", e, String::from_utf8_lossy(&o.stderr)))
                    }
                }
                Err(ee) => Err(format!("ffmpeg not found at {:?}: {} / sidecar err: {}", bin, ee, e)),
            }
        }
    }
}

#[tauri::command]
pub fn probe_video(app: tauri::AppHandle, path: String) -> Result<ProbeResult, String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("File not found: {}", path));
    }
    let file_size = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);

    // Try ffprobe JSON
    let probe_bin = ffprobe_path_resolved();
    let mut cmd = Command::new(&probe_bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.arg("-v")
        .arg("error")
        .arg("-select_streams")
        .arg("v:0")
        .arg("-show_entries")
        .arg("stream=codec_name,width,height,r_frame_rate,avg_frame_rate,duration,codec_type")
        .arg("-show_entries")
        .arg("format=duration,size")
        .arg("-of")
        .arg("json")
        .arg(&path);

    let output = cmd.output();
    if let Ok(out) = output {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&stdout) {
                // Parse stream
                let stream = json
                    .get("streams")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| arr.first());
                let format = json.get("format");

                let mut width = 0u32;
                let mut height = 0u32;
                let mut codec = String::from("unknown");
                let mut fps = 30.0;
                let mut duration = 0.0;

                if let Some(s) = stream {
                    width = s.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    height = s.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
                    codec = s
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("unknown")
                        .to_string();
                    let r_frame = s.get("r_frame_rate").and_then(|v| v.as_str()).unwrap_or("");
                    let avg_frame = s.get("avg_frame_rate").and_then(|v| v.as_str()).unwrap_or("");
                    fps = parse_fps(r_frame);
                    if fps == 0.0 || fps.is_nan() || fps.is_infinite() {
                        fps = parse_fps(avg_frame);
                    }
                    if fps == 0.0 {
                        fps = 30.0;
                    }
                    if let Some(d) = s.get("duration").and_then(|v| v.as_str()).and_then(|d| d.parse::<f64>().ok()) {
                        duration = d;
                    }
                }
                // Fallback duration from format
                if duration == 0.0 {
                    if let Some(f) = format {
                        if let Some(d) = f.get("duration").and_then(|v| v.as_str()).and_then(|d| d.parse::<f64>().ok()) {
                            duration = d;
                        } else if let Some(d) = f.get("duration").and_then(|v| v.as_f64()) {
                            duration = d;
                        }
                    }
                }
                // If still 0, warn but return what we have (UI handles)
                // Validate size/duration sanity - file >2GB handled by UI warning FR1.3
                if width > 0 && height > 0 && p.extension().and_then(|v| v.to_str())
                    .is_some_and(|ext| ["mp4", "mov", "mkv", "webm"].iter().any(|v| ext.eq_ignore_ascii_case(v))) {
                    use tauri::Manager;
                    app.asset_protocol_scope().allow_file(p).map_err(|e| e.to_string())?;
                }
                if width == 0 && height == 0 {
                    // Audio-only or probe failed partially, fallback to defaults but keep codec
                    width = 1920;
                    height = 1080;
                }
                return Ok(ProbeResult {
                    duration,
                    width,
                    height,
                    fps,
                    codec,
                    path,
                });
            } else {
                // JSON parse failed, fallback below
                let stderr = String::from_utf8_lossy(&out.stderr);
                eprintln!("probe_video json parse failed: stdout: {} stderr: {}", stdout, stderr);
            }
        } else {
            let stderr = String::from_utf8_lossy(&out.stderr);
            // Fallback to mock if ffprobe exists but failed (e.g., no video stream)
            if stderr.contains("Invalid data") || out.stdout.is_empty() {
                // Try alternative: probe without select_streams for audio-only?
            }
            eprintln!("ffprobe failed for {}: {}", path, stderr);
        }
    } else {
        eprintln!("ffprobe spawn failed: {:?}", output.err());
    }

    // Fallback mock — still return usable data for UI, but log warning
    // This ensures UI doesn't block if ffprobe missing or file is audio-only
    let fallback_duration = 0.0;
    let size_mb = file_size as f64 / (1024.0 * 1024.0);
    eprintln!("probe_video fallback for {} (size {:.1} MB) — using mock 1920x1080 30fps", path, size_mb);
    Ok(ProbeResult {
        duration: fallback_duration,
        width: 1920,
        height: 1080,
        fps: 30.0,
        codec: "h264".into(),
        path,
    })
}

/// Generate waveform PNG via ffmpeg showwavespic — fallback for large files >30min (FR2.4)
/// Uses: ffmpeg -y -i input -filter_complex showwavespic=s=WxH:colors=#EC4899 -frames:v 1 output.png
/// Returns path to generated PNG in temp_dir
#[tauri::command]
pub fn generate_waveform(app: tauri::AppHandle, input: String, temp_dir: String, width: u32, height: u32) -> Result<String, String> {
    let input_path = PathBuf::from(&input);
    if !input_path.exists() {
        return Err(format!("Input not found: {}", input));
    }
    let temp_path = PathBuf::from(&temp_dir);
    std::fs::create_dir_all(&temp_path).map_err(|e| format!("Failed to create temp dir: {}", e))?;
    let stem = input_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "waveform".to_string());
    let png_path = temp_path.join(format!("{}_waveform_{}x{}.png", stem, width, height));

    let ffmpeg_bin = ffmpeg_path_resolved();
    let mut cmd = Command::new(&ffmpeg_bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    // showwavespic: WxH, colors, scale lin
    let filter = format!("showwavespic=s={}x{}:colors=#EC4899:split_channels=0:scale=lin", width, height);
    cmd.arg("-y")
        .arg("-hide_banner")
        .arg("-loglevel")
        .arg("error")
        .arg("-i")
        .arg(&input)
        .arg("-filter_complex")
        .arg(&filter)
        .arg("-frames:v")
        .arg("1")
        .arg(png_path.to_str().unwrap());

    let output = cmd.output().map_err(|e| format!("Failed to spawn ffmpeg for waveform: {} — {:?}", e, ffmpeg_bin))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg showwavespic failed: {} stderr: {}", output.status, stderr));
    }
    if !png_path.exists() {
        return Err(format!("Waveform PNG not created at {}", png_path.display()));
    }
    use tauri::Manager;
    app.asset_protocol_scope().allow_file(&png_path).map_err(|e| e.to_string())?;
    Ok(png_path.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn encode_subtitles(input: String, output: String, job: String, durations: Vec<f64>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if !job.starts_with("retext-") || !job.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err("Invalid export directory".into());
        }
        if durations.is_empty() || durations.iter().any(|v| !v.is_finite() || *v <= 0.0) {
            return Err("Invalid overlay timing".into());
        }
        let destination = Path::new(&output);
        if destination.extension().and_then(|ext| ext.to_str()).map(str::to_ascii_lowercase).as_deref() != Some("mp4") {
            return Err("Pilih nama berkas dengan ekstensi .mp4.".into());
        }
        if let (Ok(source), Ok(target)) = (std::fs::canonicalize(&input), std::fs::canonicalize(destination)) {
            if source == target { return Err("Pilih nama keluaran yang berbeda dari video asli.".into()); }
        }
        let staged = destination.with_file_name(format!(".{job}.mp4"));
        let dir = std::env::temp_dir().join(&job);
        let mut manifest = String::from("ffconcat version 1.0\n");
        for (i, duration) in durations.iter().enumerate() {
            manifest.push_str(&format!("file '{i}.png'\noption framerate 1000\nduration {duration:.9}\n"));
        }
        std::fs::write(dir.join("frames.txt"), manifest).map_err(|e| e.to_string())?;
        let mut cmd = Command::new(ffmpeg_path_resolved());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        std::fs::OpenOptions::new().write(true).create_new(true).open(&staged).map_err(|e| e.to_string())?;
        let result = cmd.current_dir(dir).args(["-nostdin", "-y", "-loglevel", "error", "-i", &input,
            "-f", "concat", "-safe", "0", "-i", "frames.txt", "-filter_complex",
            "[0:v:0][1:v]overlay=0:0,pad=ceil(iw/2)*2:ceil(ih/2)*2[v]", "-map", "[v]", "-map", "0:a?",
            "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"]).arg(&staged)
            .output().map_err(|e| e.to_string())
            .and_then(|out| if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).into_owned()) })
            .and_then(|_| std::fs::rename(&staged, destination).map_err(|e| e.to_string()));
        if result.is_err() { let _ = std::fs::remove_file(staged); }
        result
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod export_tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires local FFmpeg with libx264"]
    async fn export_preserves_overlay_interval() {
        for size in ["160x90", "90x160"] {
            let job = format!("retext-qa-{}-{}", std::process::id(), size);
            let dir = std::env::temp_dir().join(&job);
            std::fs::create_dir(&dir).unwrap();
            let ffmpeg = |args: &[&str]| {
                let result = Command::new(ffmpeg_path_resolved()).current_dir(&dir).args(args).output().unwrap();
                assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
                result.stdout
            };
            ffmpeg(&["-v", "error", "-f", "lavfi", "-i", &format!("color=black:s={size}:r=25:d=1"), "input.mp4"]);
            for (i, rgb) in ["black@0", "white", "black@0"].iter().enumerate() {
                ffmpeg(&["-v", "error", "-f", "lavfi", "-i", &format!("color={rgb}:s={size},format=rgba"), "-frames:v", "1", &format!("{i}.png")]);
            }
            encode_subtitles(dir.join("input.mp4").to_string_lossy().into_owned(),
                dir.join("result.mp4").to_string_lossy().into_owned(), job, vec![0.2, 0.4, 0.4]).await.unwrap();
            let pixels = ffmpeg(&["-v", "error", "-i", "result.mp4", "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
            assert_eq!(pixels.len(), 25);
            for (frame, luma) in pixels.iter().enumerate() {
                assert_eq!(*luma > 128, (5..15).contains(&frame), "{size} frame {frame}");
            }
            for name in ["input.mp4", "result.mp4", "0.png", "1.png", "2.png", "frames.txt"] {
                std::fs::remove_file(dir.join(name)).unwrap();
            }
            std::fs::remove_dir(dir).unwrap();
        }
    }
}
