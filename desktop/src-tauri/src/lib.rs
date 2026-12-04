#[cfg(target_os = "android")]
mod android_media;
#[cfg(not(target_os = "android"))]
pub mod ffmpeg;
pub mod whisper;

use tauri_plugin_dialog::init as dialog_init;
use tauri_plugin_fs::init as fs_init;
use tauri_plugin_shell::init as shell_init;
use tauri_plugin_store::Builder as StoreBuilder;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(fs_init())
        .plugin(dialog_init())
        .plugin(StoreBuilder::default().build())
        .plugin(shell_init());
    #[cfg(not(target_os = "android"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        ffmpeg::encode_subtitles,
        ffmpeg::ffmpeg_version,
        ffmpeg::extract_audio,
        ffmpeg::probe_video,
        ffmpeg::generate_waveform,
        whisper::transcribe,
        whisper::list_models,
        whisper::download_model,
        whisper::cancel_download,
        whisper::cancel_transcribe,
        whisper::delete_model,
        whisper::get_model_file_size
    ]);
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(android_media::init())
        .invoke_handler(tauri::generate_handler![
            android_media::encode_subtitles,
            android_media::extract_audio,
            android_media::probe_video,
            android_media::save_android_download,
            android_media::android_waveform,
            whisper::transcribe,
            whisper::list_models,
            whisper::download_model,
            whisper::cancel_download,
            whisper::cancel_transcribe,
            whisper::delete_model,
            whisper::get_model_file_size
        ]);
    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri app");
}
