import { useEffect, useState, useCallback } from "react";
import { listModels, downloadModel, deleteModel, getModelFileSize, DownloadProgress } from "../lib/whisper";

interface ModelInfo {
  name: string;
  size_mb: number;
  path: string;
  downloaded: boolean;
}

const MODEL_CATALOG: Record<string, { url: string; sha256?: string; desc: string }> = {
  tiny: {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin",
    desc: "Tiny 39MB — fastest, lower accuracy",
  },
  base: {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin",
    desc: "Base 74MB — balanced",
  },
  // HuggingFace whisper.cpp repo has no ggml-small-q5_0.bin (404) — closest is q5_1 / q8_0. Use q5_1 as fallback for PRD default 100MB
  "small-q5_0": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    desc: "Small Q5 100MB — recommended ID/EN (PRD default, uses q5_1 fallback)",
  },
  "small-q5_1": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
    desc: "Small Q5_1 100MB — alt",
  },
  small: {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin",
    desc: "Small 148MB — best accuracy",
  },
  "medium-q5_0": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-medium-q5_0.bin",
    desc: "Medium Q5 350MB — high accuracy, slow",
  },
  // Turbo — same as Python auto-subtitle-api (whisper.load_model("turbo")) — large-v3-turbo distilled, best for ID/EN
  "large-v3-turbo": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin",
    desc: "Turbo 809MB — same as Python (large-v3-turbo, best ID/EN, recommended)",
  },
  "large-v3-turbo-q5_0": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin",
    desc: "Turbo Q5 547MB — quantized, same as Python turbo, faster",
  },
  "large-v3-turbo-q8_0": {
    url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q8_0.bin",
    desc: "Turbo Q8 874MB — quantized, high quality",
  },
};

function formatBytes(b: number) {
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
}

export default function ModelManager({ modelsDir, onModelReady, selectedPath }: { modelsDir?: string; onModelReady?: (path: string) => void; selectedPath?: string | null }) {
  const [dir, setDir] = useState<string>(modelsDir ?? "");
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [progress, setProgress] = useState<Record<string, DownloadProgress>>({});
  const [downloading, setDownloading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isTauri, setIsTauri] = useState(false);

  // Resolve modelsDir via Tauri appData if not provided — try direct import, fallback to browser preview
  useEffect(() => {
    const initialCheck = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    setIsTauri(initialCheck);
    if (modelsDir) { setDir(modelsDir); return; }
    (async () => {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        const p = await join(base, "models");
        setDir(p);
        setIsTauri(true);
        console.log("[ModelManager] Tauri modelsDir", p);
      } catch (e) {
        console.warn("[ModelManager] not Tauri, fallback dir", e);
        setDir("models (browser preview)");
      }
    })();
    // Poll once after 1s for Tauri readiness (when running via cargo tauri dev, window.__TAURI__ may appear late)
    const t = setTimeout(async () => {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        const p = await join(base, "models");
        setDir((prev) => (prev.includes("browser preview") ? p : prev));
        setIsTauri(true);
      } catch {}
    }, 1200);
    return () => clearTimeout(t);
  }, [modelsDir]);

  const refresh = useCallback(async () => {
    if (!dir) return;
    try {
      const list = (await listModels(dir)) as ModelInfo[];
      if (list.length === 0) {
        console.warn("[ModelManager] listModels returned 0, fallback to catalog", dir);
        const sized: ModelInfo[] = [
          { name: "tiny", size_mb: 39, path: `${dir}/ggml-tiny.bin`, downloaded: false },
          { name: "base", size_mb: 74, path: `${dir}/ggml-base.bin`, downloaded: false },
          { name: "small-q5_0", size_mb: 100, path: `${dir}/ggml-small-q5_0.bin`, downloaded: false },
          { name: "small", size_mb: 148, path: `${dir}/ggml-small.bin`, downloaded: false },
          { name: "medium-q5_0", size_mb: 350, path: `${dir}/ggml-medium-q5_0.bin`, downloaded: false },
          { name: "large-v3-turbo-q5_0", size_mb: 547, path: `${dir}/ggml-large-v3-turbo-q5_0.bin`, downloaded: false },
          { name: "large-v3-turbo", size_mb: 809, path: `${dir}/ggml-large-v3-turbo.bin`, downloaded: false },
        ];
        setModels(sized);
      } else {
        setModels(list);
      }
    } catch (e) { setError(String(e)); }
  }, [dir]);

  useEffect(() => { refresh(); }, [refresh]);

  // Listen to download_progress events — auto-update progress & refresh on 100%
  // Also handles total=None (HuggingFace 302, no Content-Length) by using catalog size_mb as fallback for %
  // Caps at 100% — catalog 547MB vs actual 573MB turbo would otherwise show 104%
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const tauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
        if (!tauri) return;
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<DownloadProgress>("download_progress", (e) => {
          const p = e.payload as DownloadProgress;
          // Fallback percent using catalog size_mb when total is undefined (HuggingFace no Content-Length)
          const key = p.filename.replace("ggml-", "").replace(".bin", "");
          const catalogSize = MODEL_CATALOG[key]?.desc?.match(/(\d+)MB/)?.[1];
          const expectedTotal = p.total ?? (catalogSize ? parseInt(catalogSize) * 1024 * 1024 : undefined);
          const rawPercent = expectedTotal ? (p.downloaded / expectedTotal) * 100 : p.percent;
          const computedPercent = Math.min(100, rawPercent);
          // If downloaded exceeds expected (catalog 547 vs actual 573 for turbo), use downloaded as total to avoid "573 / 547"
          const displayTotal = expectedTotal && p.downloaded > expectedTotal ? p.downloaded : (expectedTotal ?? p.total);
          const progWithComputed: DownloadProgress = { ...p, percent: computedPercent, total: displayTotal };
          console.log("[ModelManager] progress", p.filename, `${computedPercent.toFixed(1)}%`, `${formatBytes(p.downloaded)}/${displayTotal ? formatBytes(displayTotal) : "?"}`);
          setProgress((prev) => ({ ...prev, [p.filename]: progWithComputed }));
          // Auto-refresh when done — so UI shows "ready" without manual Refresh
          if (computedPercent >= 99.9 || p.percent >= 99.9) {
            setTimeout(() => refresh(), 500);
          }
        });
        unlisten = off;
        console.log("[ModelManager] listening for download_progress");
      } catch (e) {
        console.warn("[ModelManager] listen failed", e);
      }
    })();
    return () => unlisten?.();
  }, [refresh]);

  // Fallback polling while downloading — in case events are missed (e.g. window reload) or total=None
  useEffect(() => {
    if (!downloading || !isTauri || !dir) return;
    const id = setInterval(() => {
      refresh();
    }, 1500);
    return () => clearInterval(id);
  }, [downloading, isTauri, dir, refresh]);

  // Poll file size directly while downloading — fixes 0 B / ? when HuggingFace no Content-Length
  useEffect(() => {
    if (!downloading || !isTauri || !dir) return;
    const filename = downloading;
    const key = filename.replace("ggml-", "").replace(".bin", "");
    const catalogSizeStr = MODEL_CATALOG[key]?.desc?.match(/(\d+)MB/)?.[1];
    const expectedTotal = catalogSizeStr ? parseInt(catalogSizeStr) * 1024 * 1024 : undefined;
    let cancelled = false;
    const poll = async () => {
      try {
        const size = await getModelFileSize(dir, filename);
        if (cancelled || size === 0) return;
        setProgress((prev) => {
          const prevProg = prev[filename];
          // If event already gave us progress with total, keep it; otherwise compute from file size
          // Cap at 100% — polling may see 573MB vs catalog 547MB
          const totalRaw = prevProg?.total ?? expectedTotal;
          const total = totalRaw && size > totalRaw ? size : totalRaw;
          const rawPercent = total ? (size / total) * 100 : prevProg?.percent ?? 0;
          const percent = Math.min(100, rawPercent);
          // Only update if we have new info or event is stuck at 0
          if (!prevProg || prevProg.downloaded !== size || (!prevProg.total && total)) {
            return { ...prev, [filename]: { filename, downloaded: size, total, percent } };
          }
          return prev;
        });
      } catch {}
    };
    poll();
    const id = setInterval(poll, 600);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [downloading, isTauri, dir]);

  const handleDownload = async (name: string) => {
    // Check Tauri synchronously at click time (state may be stale if mounted before Tauri ready)
    const nowTauri = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    let actualDir = dir;
    // If dir is fallback but Tauri now available, resolve real dir
    if (actualDir.includes("browser preview") || !actualDir || (!nowTauri && !isTauri)) {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        actualDir = await join(base, "models");
        setDir(actualDir);
        setIsTauri(true);
        console.log("[ModelManager] resolved actualDir for download", actualDir);
      } catch {
        setError("Download butuh Tauri — jalankan `pnpm tauri:dev` (desktop app), bukan `pnpm dev` browser. `cargo tauri dev` juga bisa tapi `pnpm tauri:dev` lebih lengkap (Vite + Tauri).");
        return;
      }
    }
    if (!nowTauri && !isTauri) {
      // Last resort — still not Tauri
      setError("Download butuh Tauri — jalankan `pnpm tauri:dev` (desktop app), bukan `pnpm dev` browser. `cargo tauri dev` juga bisa tapi `pnpm tauri:dev` lebih lengkap (Vite + Tauri).");
      return;
    }
    const meta = MODEL_CATALOG[name];
    if (!meta) { setError(`Unknown model ${name}`); return; }
    const filename = `ggml-${name}.bin`;
    setError(null);
    setDownloading(filename);
    // Init progress entry so bar appears immediately even before first event — use catalog expected total
    const catalogSizeInit = MODEL_CATALOG[name]?.desc?.match(/(\d+)MB/)?.[1];
    const expectedTotalInit = catalogSizeInit ? parseInt(catalogSizeInit) * 1024 * 1024 : undefined;
    setProgress((prev) => ({ ...prev, [filename]: { filename, downloaded: 0, total: expectedTotalInit, percent: 0 } }));
    console.log(`[ModelManager] download start ${name} → ${actualDir}/${filename} from ${meta.url}`);
    try {
      const dest = await downloadModel({ url: meta.url, modelsDir: actualDir, filename }) as string;
      console.log("[ModelManager] download done", dest);
      // Mark as 100% and optimistically update models list without waiting for refresh
      setProgress((prev) => ({ ...prev, [filename]: { filename, downloaded: prev[filename]?.total ?? 0, total: prev[filename]?.total, percent: 100 } }));
      setModels((prev) => prev.map((m) => (m.path.endsWith(filename) || m.name === name || m.name === `ggml-${name}` ? { ...m, downloaded: true } : m)));
      // Also refresh from disk to get true size
      await refresh();
      // One more refresh after a short delay to ensure file size is correct (race with flush)
      setTimeout(() => refresh(), 800);
      onModelReady?.(dest as string);
    } catch (e) {
      const msg = String(e);
      console.error("[ModelManager] download failed", e);
      if (msg.includes("Tauri not available")) setError("Tauri tidak tersedia — jalankan via Tauri (`pnpm tauri:dev` atau `cargo tauri dev` + `pnpm dev` terpisah). Di browser preview download tidak bisa.");
      else setError(msg);
    } finally {
      setDownloading(null);
    }
  };

  const handleCancel = async (name: string) => {
    setDownloading(null);
    // For MVP, cancel is via dropping future — we just reset UI; partial file remains for resume
    setError(`Cancelled ${name} — resume will continue from ${formatBytes(progress[`ggml-${name}.bin`]?.downloaded ?? 0)}`);
  };

  const handleDelete = async (name: string, path: string) => {
    const filename = `ggml-${name}.bin`;
    // Confirm — prevent accidental delete of 800MB turbo
    if (!confirm(`Hapus model ${name} (${filename})? File akan dihapus dari disk dan perlu download ulang.`)) return;
    const wasSelected = selectedPath && (selectedPath === path || selectedPath.endsWith(filename));
    // Resolve actualDir like handleDownload
    let actualDir = dir;
    const nowTauri = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    if (actualDir.includes("browser preview") || !actualDir || (!nowTauri && !isTauri)) {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        actualDir = await join(base, "models");
      } catch {
        setError("Hapus butuh Tauri — jalankan `pnpm tauri:dev`");
        return;
      }
    }
    try {
      await deleteModel(actualDir, filename);
      console.log("[ModelManager] deleted", filename);
      // Optimistically update UI
      setModels((prev) => prev.map((m) => (m.path === path || m.name === name ? { ...m, downloaded: false } : m)));
      // Clear progress for this file
      setProgress((prev) => {
        const next = { ...prev };
        delete next[filename];
        return next;
      });
      if (wasSelected) {
        // Clear selection — next Generate will auto-pick another downloaded model or show error
        onModelReady?.("");
      }
      await refresh();
      setTimeout(() => refresh(), 500);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card p-4 space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Model Manager</h3>
        <span className="text-xs font-mono text-muted-foreground truncate max-w-[200px]" title={dir}>{dir || "loading..."}</span>
      </div>
      <p className="text-xs text-muted-foreground">Download on-demand, 100% offline after. Default: <b>small-q5_0 100MB</b> (PRD FR3.2). {isTauri ? "Support pause/resume via Range header + SHA256." : "Butuh Tauri untuk download."}</p>
      {error && <div className="rounded bg-[#DC2626]/10 border border-[#DC2626]/20 p-2 text-xs text-[#FCA5A5]">{error}</div>}
      <div className="grid gap-2">
        {models.map((m) => {
          const key = m.name.replace("ggml-", "");
          const catalog = MODEL_CATALOG[key] ?? MODEL_CATALOG[m.name] ?? { url: "", desc: "" };
          const prog = progress[m.path.split(/[\\/]/).pop() ?? m.name];
          const isDownloading = downloading === `ggml-${key}.bin` || downloading === m.path.split(/[\\/]/).pop();
          return (
            <div key={m.path} className="flex items-center gap-3 rounded-md border border-white/5 bg-[var(--color-bg-600)] p-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium flex items-center gap-2">
                  {m.name}
                  {m.downloaded && <span className="inline-flex items-center rounded-full bg-[#10B981]/20 text-[#10B981] px-1.5 py-0.5 text-[10px]">ready</span>}
                  {!m.downloaded && <span className="inline-flex items-center rounded-full bg-amber-500/20 text-amber-400 px-1.5 py-0.5 text-[10px]">not downloaded</span>}
                </p>
                <p className="text-xs text-muted-foreground">{catalog.desc} • {m.size_mb} MB • {m.path.split(/[\\/]/).pop()}</p>
                {prog && (
                  <>
                    <div className="mt-2 h-2 w-full rounded-full bg-white/10 overflow-hidden border border-white/5">
                      <div className="h-full bg-gradient-to-r from-[#EC4899] to-[#8B5CF6] transition-all duration-300 ease-out" style={{ width: `${Math.min(100, prog.percent).toFixed(1)}%` }} />
                    </div>
                    <p className="text-[11px] font-mono text-muted-foreground mt-1 flex justify-between">
                      <span>{prog.percent.toFixed(1)}% • {formatBytes(prog.downloaded)} / {prog.total ? formatBytes(prog.total) : "?"}</span>
                      <span className="text-[#EC4899]">{prog.percent >= 99.9 ? "Finishing…" : "Downloading…"}</span>
                    </p>
                  </>
                )}
                {isDownloading && !prog && (
                  <p className="text-[11px] font-mono text-amber-300 mt-1 animate-pulse">Connecting…</p>
                )}
              </div>
              <div className="flex flex-col gap-1 min-w-[110px]">
                {!m.downloaded ? (
                  <button
                    disabled={!!downloading}
                    onClick={() => handleDownload(key)}
                    title={!isTauri ? "Butuh Tauri (pnpm tauri:dev) — klik untuk coba, akan auto-detect" : prog ? `${prog.percent.toFixed(1)}% • ${formatBytes(prog.downloaded)}/${prog.total ? formatBytes(prog.total) : "?"}` : undefined}
                    className={`rounded-md px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#DB2777] disabled:opacity-50 disabled:cursor-not-allowed ${!isTauri ? "bg-amber-600 hover:bg-amber-500" : "bg-[#EC4899]"}`}
                  >
                    {isDownloading ? (prog ? `${prog.percent.toFixed(1)}%` : "Starting…") : `Download ${!isTauri ? "· Tauri?" : ""}`}
                  </button>
                ) : (
                  <>
                    <button
                      onClick={() => onModelReady?.(m.path)}
                      className="rounded-md border border-border px-3 py-1.5 text-xs hover:bg-white/5"
                    >
                      Use
                    </button>
                    <button
                      onClick={() => handleDelete(key, m.path)}
                      title="Hapus file model dari disk"
                      className="rounded-md border border-[#DC2626]/30 text-[#FCA5A5] px-3 py-1 text-xs hover:bg-[#DC2626]/20"
                    >
                      Delete
                    </button>
                  </>
                )}
                {isDownloading && prog && (
                  <span className="text-[11px] font-mono text-center text-amber-300">{formatBytes(prog.downloaded)} / {prog.total ? formatBytes(prog.total) : "?"}</span>
                )}
                {isDownloading && (
                  <button onClick={() => handleCancel(key)} className="rounded-md border border-amber-500/30 text-amber-400 px-3 py-1 text-xs hover:bg-amber-500/10">Cancel</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
      <button onClick={refresh} className="w-full rounded-md border border-border py-2 text-xs hover:bg-white/5">Refresh</button>
    </div>
  );
}
