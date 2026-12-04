// Frontend wrapper for whisper — task 3.x
export interface TranscribeOptions {
  wavPath: string;
  modelPath: string;
  language?: string;
}

async function tryInvoke<T>(cmd: string, args?: unknown, fallback?: T): Promise<T> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke(cmd, args as never)) as T;
  } catch (e: unknown) {
    if (fallback !== undefined) return fallback;
    // Preserve the original error message from Rust/Tauri for debugging
    const msg = e instanceof Error ? e.message : String(e);
    if (msg && msg !== "Tauri not available" && !msg.includes("importing a module from a script")) {
      throw new Error(msg);
    }
    throw new Error("Tauri not available — jalankan via `pnpm tauri:dev`");
  }
}

export async function transcribe(opts: TranscribeOptions) {
  // No silent fallback — let caller handle Tauri vs browser explicitly for debug
  return await tryInvoke("transcribe", opts);
}

export async function listModels(modelsDir: string) {
  try {
    return await tryInvoke("list_models", { modelsDir });
  } catch {
    // Fallback for browser preview — mimic Rust list_models defaults (7 entries, includes turbo)
    const dir = modelsDir || "models";
    return [
      { name: "tiny", size_mb: 39, path: `${dir}/ggml-tiny.bin`, downloaded: false },
      { name: "base", size_mb: 74, path: `${dir}/ggml-base.bin`, downloaded: false },
      { name: "small-q5_0", size_mb: 100, path: `${dir}/ggml-small-q5_0.bin`, downloaded: false },
      { name: "small", size_mb: 148, path: `${dir}/ggml-small.bin`, downloaded: false },
      { name: "medium-q5_0", size_mb: 350, path: `${dir}/ggml-medium-q5_0.bin`, downloaded: false },
      { name: "large-v3-turbo-q5_0", size_mb: 547, path: `${dir}/ggml-large-v3-turbo-q5_0.bin`, downloaded: false },
      { name: "large-v3-turbo", size_mb: 809, path: `${dir}/ggml-large-v3-turbo.bin`, downloaded: false },
    ];
  }
}

export interface DownloadProgress {
  filename: string;
  downloaded: number;
  total?: number;
  percent: number;
}

export async function downloadModel(opts: { url: string; modelsDir: string; filename: string; expectedSha256?: string }) {
  return await tryInvoke("download_model", { url: opts.url, modelsDir: opts.modelsDir, filename: opts.filename, expectedSha256: opts.expectedSha256 ?? null });
}

export async function cancelDownload(filename: string, modelsDir: string) {
  return await tryInvoke("cancel_download", { filename, modelsDir }, undefined as never);
}

export async function deleteModel(modelsDir: string, filename: string) {
  return await tryInvoke("delete_model", { modelsDir, filename });
}

export async function getModelFileSize(modelsDir: string, filename: string): Promise<number> {
  try {
    return (await tryInvoke<number>("get_model_file_size", { modelsDir, filename })) as number;
  } catch {
    return 0;
  }
}

export async function cancelTranscribe() {
  return await tryInvoke("cancel_transcribe", {}, undefined as never);
}
