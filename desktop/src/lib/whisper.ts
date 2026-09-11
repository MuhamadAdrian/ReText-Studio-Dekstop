// Frontend wrapper for whisper — task 3.x
export interface TranscribeOptions {
  wavPath: string;
  modelPath: string;
  language?: string;
}

export async function transcribe(opts: TranscribeOptions) {
  const tauri = (window as unknown as { __TAURI__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI__;
  if (tauri) {
    return await tauri.invoke("transcribe", opts);
  }
  return { words: [], segments: [] };
}

export async function listModels(modelsDir: string) {
  const tauri = (window as unknown as { __TAURI__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI__;
  if (tauri) {
    return await tauri.invoke("list_models", { modelsDir });
  }
  return [
    { name: "small-q5_0", size_mb: 100, path: `${modelsDir}/ggml-small-q5_0.bin`, downloaded: false },
    { name: "base", size_mb: 74, path: `${modelsDir}/ggml-base.bin`, downloaded: false },
  ];
}
