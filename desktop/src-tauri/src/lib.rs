mod ffmpeg;
mod whisper;

use tauri_plugin_fs::init as fs_init;
use tauri_plugin_dialog::init as dialog_init;
use tauri_plugin_store::Builder as StoreBuilder;
use tauri_plugin_shell::init as shell_init;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(fs_init())
        .plugin(dialog_init())
        .plugin(StoreBuilder::default().build())
        .plugin(shell_init())
        .invoke_handler(tauri::generate_handler![
            ffmpeg::ffmpeg_version,
            ffmpeg::extract_audio,
            ffmpeg::probe_video,
            whisper::transcribe,
            whisper::list_models
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri app");
}
