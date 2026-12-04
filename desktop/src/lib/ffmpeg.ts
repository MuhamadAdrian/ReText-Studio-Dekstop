// Frontend wrapper for Tauri ffmpeg commands — task 2.2-2.3
// Calls Rust invoke `ffmpeg::probe_video`, `extract_audio` when Tauri is available,
// falls back to mock during `pnpm dev` (vite only).

export interface ProbeResult {
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  path: string;
  title?: string;
}

async function tryInvoke<T>(cmd: string, args?: unknown, fallback?: T): Promise<T> {
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    return (await invoke(cmd, args as never)) as T;
  } catch (e: unknown) {
    if (fallback !== undefined) return fallback;
    // Preserve the original error message from Rust/Tauri for debugging
    const msg = e instanceof Error ? e.message : String(e);
    if (msg && !msg.includes("importing a module from a script")) {
      throw new Error(msg);
    }
    throw new Error("Tauri not available");
  }
}

export async function probeVideo(path: string): Promise<ProbeResult> {
  const preview = "__TAURI_INTERNALS__" in window ? undefined : { duration: 0, width: 1920, height: 1080, fps: 30, codec: "h264", path };
  return tryInvoke<ProbeResult>("probe_video", { path }, preview);
}

export async function extractAudio(input: string, tempDir: string): Promise<string> {
  return await tryInvoke<string>("extract_audio", { input, tempDir });
}

export async function generateWaveformImage(input: string, tempDir: string, width: number, height: number): Promise<string> {
  return await tryInvoke<string>("generate_waveform", { input, tempDir, width, height });
}
