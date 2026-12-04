import type { Project } from "@re-text/core";
import { invoke } from "@tauri-apps/api/core";
import { appCacheDir, join, tempDir } from "@tauri-apps/api/path";
import { mkdir, writeFile, remove } from "@tauri-apps/plugin-fs";
import { save } from "@tauri-apps/plugin-dialog";
import { activeCue, drawCaption } from "./renderCaption";
import { isAndroidApp } from "./platform";
import { localFonts } from "./fonts";

export async function exportVideo(
  project: Project,
  report: (s: string) => void,
) {
  const output = isAndroidApp ? "subtitle.mp4" : await save({
    defaultPath: "subtitle.mp4",
    filters: [{ name: "Video MP4", extensions: ["mp4"] }],
  });
  if (!output) return;
  const { width, height, duration, fps } = project.videoMeta;
  if (!(width > 0 && height > 0 && duration > 0))
    throw Error("Metadata video belum tersedia.");
  const available = await localFonts;
  for (const cue of project.segments) {
    const style = { ...project.globalStyle, ...cue.style };
    if (
      style.importedFont === style.fontFamily &&
      !available.includes(style.fontFamily) &&
      ![...document.fonts].some((f) => f.family === style.fontFamily)
    )
      throw Error(
        "Impor kembali font " + style.fontFamily + " sebelum ekspor.",
      );
  }
  await document.fonts.ready;
  const job = "retext-" + crypto.randomUUID(),
    dir = await join(await (isAndroidApp ? appCacheDir() : tempDir()), job);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const rate = fps > 0 ? fps : 30;
  const boundaries = new Set<number>([0, Math.ceil(duration * rate)]);
  const mark = (t: number) =>
    boundaries.add(
      Math.min(
        Math.ceil(duration * rate),
        Math.max(0, Math.ceil(t * rate - 1e-8)),
      ),
    );
  function motion(start: number, end: number) {
    for (let n = Math.ceil(start * rate); n < Math.ceil(end * rate); n++)
      if (n >= 0 && n < duration * rate) boundaries.add(n);
  }
  for (const cue of project.segments) {
    mark(cue.start);
    mark(cue.end);
    const s = { ...project.globalStyle, ...cue.style },
      seconds = (s.effectMs ?? 220) / 1000;
    if (s.entrance && s.entrance !== "none")
      motion(cue.start, Math.min(cue.end, cue.start + seconds));
    for (const [index, w] of cue.words.entries()) {
      const effect = w.style?.animation ?? s.animation;
      if (project.mode === "tiktok" || (effect && effect !== "none")) {
        mark(w.start);
        mark(w.end);
      }
      if (effect === "karaoke") {
        const end = Math.min(w.end, cue.words[index + 1]?.start ?? cue.end);
        motion(w.start, end);
        mark(end);
      } else if (effect && effect !== "none")
        motion(w.start, Math.min(w.end, w.start + seconds));
    }
  }
  const frames = [...boundaries].sort((a, b) => a - b),
    durations: number[] = [];
  await mkdir(dir);
  try {
    for (let i = 0; i < frames.length - 1; i++) {
      const t = frames[i] / rate + 1e-8,
        cue = activeCue(project, t);
      ctx.clearRect(0, 0, width, height);
      if (cue) drawCaption(ctx, width, height, project, cue, t);
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) =>
          b ? resolve(b) : reject(Error("Gagal merender subtitle.")),
        ),
      );
      await writeFile(
        await join(dir, i + ".png"),
        new Uint8Array(await blob.arrayBuffer()),
      );
      durations.push((frames[i + 1] - frames[i]) / rate);
      if (i % 10 === 0)
        report(
          "Merender subtitle " +
            Math.round((100 * i) / (frames.length - 1)) +
            "%",
        );
    }
    report("Mengodekan MP4…");
    await invoke("encode_subtitles", {
      input: project.videoPath,
      output,
      job,
      durations,
    });
    report(isAndroidApp ? "MP4 tersimpan di Download." : "MP4 tersimpan.");
  } finally {
    await remove(dir, { recursive: true });
  }
}
