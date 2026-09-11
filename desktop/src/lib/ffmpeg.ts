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
}

export async function probeVideo(path: string): Promise<ProbeResult> {
  const tauri = (window as unknown as { __TAURI__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI__;
  if (tauri) {
    return (await tauri.invoke("probe_video", { path })) as ProbeResult;
  }
  // mock for vite dev
  return { duration: 0, width: 1920, height: 1080, fps: 30, codec: "h264", path };
}

export async function extractAudio(input: string, tempDir: string): Promise<string> {
  const tauri = (window as unknown as { __TAURI__?: { invoke: (cmd: string, args?: unknown) => Promise<unknown> } }).__TAURI__;
  if (tauri) {
    return (await tauri.invoke("extract_audio", { input, tempDir })) as string;
  }
  return `${tempDir}/${input.split("/").pop()}.wav`;
}
