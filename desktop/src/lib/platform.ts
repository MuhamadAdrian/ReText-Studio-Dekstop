export const isAndroidApp = "__TAURI_INTERNALS__" in window && /Android/i.test(navigator.userAgent);

export async function saveAndroidDownload(name: string, text: string) {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_android_download", { name, text });
}
