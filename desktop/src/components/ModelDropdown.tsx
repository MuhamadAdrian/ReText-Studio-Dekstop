import { useEffect, useRef, useState } from "react";
import { listModels } from "../lib/whisper";
import ModelManager from "./ModelManager";

interface Props {
  selectedPath: string | null;
  onSelect: (path: string) => void;
}

export default function ModelDropdown({ selectedPath, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [models, setModels] = useState<Array<{ name: string; path: string; downloaded: boolean; size_mb: number }>>([]);
  const [dir, setDir] = useState("");
  const [isTauri, setIsTauri] = useState(false);
  const [downloading, setDownloading] = useState<{ filename: string; percent: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsTauri(!!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    (async () => {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        const p = await join(base, "models");
        setDir(p);
        setIsTauri(true);
        const list = (await listModels(p)) as typeof models;
        setModels(list);
        console.log("[ModelDropdown] Tauri models", p, list.length);
      } catch (e) {
        console.warn("[ModelDropdown] not Tauri, fallback", e);
        setDir("models (browser preview — Tauri needed for download)");
        const list = (await listModels("models")) as typeof models;
        setModels(list);
      }
    })();
    // Poll for late Tauri (cargo vs pnpm)
    const t = setTimeout(async () => {
      try {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        const base = await appDataDir();
        const p = await join(base, "models");
        setDir((prev) => (prev.includes("browser preview") ? p : prev));
        setIsTauri(true);
        const list = (await listModels(p)) as typeof models;
        setModels((prev) => (prev.length && prev[0].path.includes("browser preview") ? list : prev));
      } catch {}
    }, 1500);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onEsc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    if (open) {
      document.addEventListener("click", onClick);
      document.addEventListener("keydown", onEsc);
      // Auto-refresh when opening — so "not downloaded" → "ready" without manual Refresh
      refresh();
    }
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onEsc);
    };
  }, [open]);

  // Listen to download_progress globally — show badge on button even when dropdown closed
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<{ filename: string; percent: number; downloaded: number; total?: number }>("download_progress", (e) => {
          const p = e.payload as { filename: string; percent: number };
          setDownloading({ filename: p.filename, percent: p.percent });
          if (p.percent >= 99.9) {
            setTimeout(() => {
              setDownloading(null);
              refresh();
            }, 800);
          }
        });
        unlisten = off;
      } catch {}
    })();
    return () => unlisten?.();
  }, []);

  const refresh = async () => {
    if (!dir) return;
    try {
      const list = (await listModels(isTauri ? dir : "models")) as typeof models;
      if (list.length === 0) {
        const fb = (await listModels("models")) as typeof models;
        setModels(fb.length ? fb : list);
      } else setModels(list);
    } catch {
      try {
        const fb = (await listModels("models")) as typeof models;
        if (fb.length) setModels(fb);
      } catch {}
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs hover:bg-white/5 transition-colors"
      >
        <span className={`h-2 w-2 rounded-full ${downloading ? "bg-[#EC4899] animate-pulse" : isTauri ? "bg-[#10B981] animate-pulse" : "bg-amber-400"}`} />
        <span className="max-w-[140px] truncate">
          {downloading ? `${downloading.filename.replace("ggml-", "").replace(".bin", "")} ${downloading.percent.toFixed(0)}%` : selectedPath ? selectedPath.split(/[\\/]/).pop() : "Select Model"}
        </span>
        <span className={`text-muted-foreground text-[10px] transition-transform ${open ? "rotate-180" : ""}`}>▼</span>
      </button>
      {downloading && (
        <div className="absolute -bottom-1 left-0 right-0 h-0.5 bg-white/10 rounded-full overflow-hidden">
          <div className="h-full bg-[#EC4899] transition-all" style={{ width: `${Math.min(100, downloading.percent)}%` }} />
        </div>
      )}
      {open && (
        <div className="fixed left-2 right-2 top-12 w-auto sm:absolute sm:left-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[420px] z-50 rounded-xl border border-border bg-[#192134] shadow-2xl max-h-[calc(100dvh-4rem)] sm:max-h-[520px] overflow-hidden flex flex-col animate-in fade-in">
          <div className="p-3 border-b border-border flex items-center justify-between bg-[#0F172A]/50">
            <span className="text-xs font-semibold">Models</span>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-mono text-muted-foreground hidden sm:inline truncate max-w-[160px]" title={dir}>{dir}</span>
              <button onClick={(e)=>{ e.stopPropagation(); refresh(); }} className="text-xs text-muted-foreground hover:text-white px-2 py-1 rounded hover:bg-white/5">Refresh</button>
            </div>
          </div>
          <div className="overflow-auto p-3 space-y-3">
            {!isTauri && (
              <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 p-3 text-xs leading-relaxed">
                <p className="font-semibold text-amber-400">Tauri belum tersedia</p>
                <p className="text-amber-200/80 mt-1">Jalankan via <code className="bg-black/30 px-1 rounded">pnpm tauri:dev</code> untuk download model 100% offline. Di browser preview, pilih file tetap bisa tapi transcribe & download butuh Tauri.</p>
              </div>
            )}
            <ModelManager selectedPath={selectedPath} onModelReady={(p) => { if (!p) { onSelect(""); } else { onSelect(p); setOpen(false); } refresh(); }} />
            {isTauri && models.filter((m)=>m.downloaded).length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-semibold">Quick select (downloaded)</p>
                {models.filter((m)=>m.downloaded).map((m)=>{
                  const isLarge = m.name.includes("large");
                  return (
                    <button key={m.path} onClick={()=>{ onSelect(m.path); setOpen(false); }} className="w-full text-left rounded-md bg-white/5 hover:bg-white/10 px-3 py-2 text-xs flex justify-between items-center transition-colors">
                      <span className="font-medium">{m.name}</span>
                      <span className="flex items-center gap-2">
                        {isLarge && <span className="text-[10px] text-amber-400 bg-amber-500/10 px-1.5 py-0.5 rounded">⚠ CPU-only crash risk</span>}
                        <span className="text-muted-foreground font-mono">{m.size_mb} MB ✓</span>
                      </span>
                    </button>
                  );
                })}
                {selectedPath && selectedPath.includes("large") && (
                  <div className="rounded-lg bg-amber-500/10 border border-amber-500/20 p-2 text-[11px] leading-relaxed mt-2">
                    <p className="font-semibold text-amber-400">⚠ Large model crash warning</p>
                    <p className="text-amber-200/80 mt-1">large-v3-turbo diketahui crash (STATUS_ACCESS_VIOLATION) di CPU-only systems. Ini bug whisper.cpp, bukan app. Gunakan <strong>small-q5_0</strong> untuk hasil yang stabil.</p>
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="p-2 border-t border-border bg-[#0F172A]/30 flex justify-end">
            <button onClick={()=>setOpen(false)} className="text-xs px-3 py-1.5 rounded border border-border hover:bg-white/5">Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
