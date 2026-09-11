use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Word {
    pub id: String,
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub confidence: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TranscribeResult {
    pub words: Vec<Word>,
    pub segments: Vec<Segment>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Segment {
    pub id: String,
    pub words: Vec<Word>,
    pub start: f64,
    pub end: f64,
}

/// Transcribe WAV 16k mono via whisper-rs (whisper.cpp) — FR3.3
/// Params: language auto (id/en), word_timestamps true, max_len 1, VAD chunked
#[tauri::command]
pub async fn transcribe(
    wav_path: String,
    model_path: String,
    language: Option<String>,
) -> Result<TranscribeResult, String> {
    // Placeholder: real impl will use whisper_rs::WhisperContext::new(model_path)
    // + WhisperState::full() with FullParams::new(SamplingStrategy::Greedy { best_of: 1 })
    // For now return mock to allow frontend pipeline 3.3 → 4.x to integrate
    if !std::path::Path::new(&wav_path).exists() {
        // Allow mock for UI dev — in real impl would error
        // Return empty to keep UI testable without model
        return Ok(TranscribeResult {
            words: vec![],
            segments: vec![],
        });
    }
    if !std::path::Path::new(&model_path).exists() {
        return Err(format!("Model not found: {} — download via model manager (task 3.2)", model_path));
    }
    let _ = language; // auto id/en
    // TODO: implement with whisper-rs, verify 10s fixture <15s on CPU (task 3.1)
    Ok(TranscribeResult {
        words: vec![],
        segments: vec![],
    })
}

#[tauri::command]
pub fn list_models(models_dir: String) -> Result<Vec<ModelInfo>, String> {
    let dir = std::path::Path::new(&models_dir);
    if !dir.exists() {
        return Ok(vec![]);
    }
    // Placeholder — real impl lists .bin files with size + SHA verify
    Ok(vec![
        ModelInfo {
            name: "small-q5_0".into(),
            size_mb: 100,
            path: dir.join("ggml-small-q5_0.bin").to_string_lossy().to_string(),
            downloaded: dir.join("ggml-small-q5_0.bin").exists(),
        },
        ModelInfo {
            name: "base".into(),
            size_mb: 74,
            path: dir.join("ggml-base.bin").to_string_lossy().to_string(),
            downloaded: dir.join("ggml-base.bin").exists(),
        },
    ])
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelInfo {
    pub name: String,
    pub size_mb: u32,
    pub path: String,
    pub downloaded: bool,
}
