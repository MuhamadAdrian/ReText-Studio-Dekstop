import { isAndroidApp } from "../lib/platform";
import { useCallback, useEffect, useRef, useState } from "react";
import { generateWaveformPeaks, generateWaveformImageFallback } from "../lib/waveform";

interface WaveformProps {
  /** Absolute video path (Tauri) or File object URL; if File, pass File via file prop instead */
  videoPath?: string;
  file?: File;
  duration: number; // seconds
  currentTime?: number; // for playhead
  onSeek?: (time: number) => void;
  viewport?: {start:number; span:number};
  height?: number; // default 60
  className?: string;
}

// Cache ImageBitmap for decoded PNG fallback (large files)
let imgBitmapCache = new Map<string, ImageBitmap>();

export default function Waveform({ videoPath, file, duration, currentTime = 0, onSeek, viewport, height = 60, className }: WaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [fallbackImg, setFallbackImg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Generate peaks or fallback image
  useEffect(() => {
    let cancelled = false;
    async function run() {
      setPeaks(null); setFallbackImg(null); setError(null); setLoading(false);
      if (!duration || duration <= 0) return;
      if (!videoPath && !file) return;
      setLoading(true);
      setError(null);
      setPeaks(null);
      setFallbackImg(null);
      try {
        // Large file ≥30min → ffmpeg showwavespic PNG fallback (spec)
        if (!isAndroidApp && duration >= 30 * 60 && videoPath) {
          try {
            const tauri = (window as unknown as { __TAURI__?: { invoke: (cmd: string, a?: unknown) => Promise<unknown> } }).__TAURI__;
            if (tauri || "__TAURI_INTERNALS__" in window) {
              // Need temp dir — use %APPDATA%/re-text/temp via Tauri appData? fallback to temp
              // For MVP, use videoPath's temp dir via invoke needs tempDir; we ask Rust via appData
              // Simplify: use fallback temp via JS temp (Tauri will create)
              const tempDir = await (async () => {
                try {
                  const { appDataDir } = await import("@tauri-apps/api/path");
                  const { join } = await import("@tauri-apps/api/path");
                  const base = await appDataDir();
                  return await join(base, "temp");
                } catch {
                  const { tempDir } = await import("@tauri-apps/api/path");
                  return tempDir();
                }
              })();
              const url = await generateWaveformImageFallback(videoPath!, tempDir, 1200, height);
              if (!cancelled) setFallbackImg(url);
              // Also try to cache as ImageBitmap for fast draw
              try {
                const img = new Image();
                img.src = url;
                await img.decode();
                const bmp = await createImageBitmap(img);
                imgBitmapCache.set(videoPath!, bmp);
              } catch {}
              return;
            }
          } catch (e) {
            console.warn("Waveform fallback failed, trying WebAudio", e);
          }
        }
        // Normal: WebAudio decode
        const input = file ?? videoPath!;
        const result = await generateWaveformPeaks(input as string | File, duration, 1200);
        if (!cancelled) setPeaks(result.peaks);
      } catch (e) {
        if (!cancelled) setError(String(e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    run();
    return () => { cancelled = true; };
  }, [videoPath, file, duration, height]);

  // Render loop — canvas 2D, optimized with requestAnimationFrame for playhead only
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.floor(rect.width * dpr);
    const h = Math.floor(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const width = rect.width;
    const heightPx = rect.height;
    const span = viewport?.span || duration || 1;
    const fullWidth = width * duration / span;
    const offset = width * (viewport?.start ?? 0) / span;

    // Background
    ctx.clearRect(0, 0, width, heightPx);
    ctx.fillStyle = "rgba(51,65,85,0.4)"; // --color-waveform bg
    ctx.fillRect(0, 0, width, heightPx);

    // Fallback image
    if (fallbackImg) {
      const bmp = videoPath ? imgBitmapCache.get(videoPath) : undefined;
      if (bmp) {
        ctx.drawImage(bmp, -offset, 0, fullWidth, heightPx);
      } else {
        // Draw placeholder while image loads — will be replaced by <img> overlay
      }
    } else if (peaks && peaks.length > 0) {
      // Draw peaks — vertical bars centered
      const colW = fullWidth / peaks.length;
      const barGap = Math.max(0, colW * 0.15);
      const barW = colW - barGap;
      ctx.fillStyle = "#94A3B8"; // muted waveform
      const mid = heightPx / 2;
      for (let i = Math.max(0, Math.floor(offset/colW)); i < Math.min(peaks.length,Math.ceil((offset+width)/colW)); i++) {
        const peak = peaks[i]; // 0..1
        const barH = Math.max(2, peak * (heightPx * 0.85));
        const x = i * colW + barGap / 2 - offset;
        const y = mid - barH / 2;
        // Rounded bars
        ctx.beginPath();
        const r = Math.min(2, barW / 2);
        // Use roundRect if available
        if ((ctx as unknown as { roundRect?: unknown }).roundRect) {
          (ctx as unknown as { roundRect: (x:number,y:number,w:number,h:number,r:number)=>void }).roundRect(x, y, barW, barH, r);
          ctx.fill();
        } else {
          ctx.fillRect(x, y, barW, barH);
        }
      }
    } else if (!loading) {
      // No data placeholder
      ctx.fillStyle = "rgba(148,163,184,0.5)";
      ctx.font = "11px JetBrains Mono, monospace";
      ctx.textAlign = "center";
      ctx.fillText(duration ? "No waveform — click to seek still works" : "No media", width / 2, heightPx / 2 + 3);
    }

    // Playhead
    if (duration > 0) {
      const x = (currentTime / span) * width - offset;
      ctx.strokeStyle = "#EC4899";
      ctx.lineWidth = 2;
      ctx.shadowColor = "rgba(236,72,153,0.6)";
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, heightPx);
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Glow dot at top
      ctx.fillStyle = "#EC4899";
      ctx.beginPath();
      ctx.arc(x, 4, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [peaks, fallbackImg, duration, currentTime, videoPath, loading, viewport]);

  // Redraw on peaks/duration/currentTime or resize
  useEffect(() => {
    draw();
  }, [draw]);

  // Handle resize
  useEffect(() => {
    const ro = new ResizeObserver(() => draw());
    if (containerRef.current) ro.observe(containerRef.current);
    return () => ro.disconnect();
  }, [draw]);

  // Click to seek
  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeek || !duration) return;
    const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
    const x = e.clientX - rect.left;
    const t = (viewport?.start ?? 0) + (x / rect.width) * (viewport?.span || duration);
    onSeek(Math.max(0, Math.min(duration, t)));
  }, [onSeek, duration, viewport]);

  return (
    <div
      ref={containerRef}
      className={className ?? "relative w-full overflow-hidden rounded-md border border-white/5 bg-[#0F172A]/50"}
      style={{ height }}
      onClick={handleClick}
      role="slider"
      aria-label="Waveform seek"
      aria-valuemin={0}
      aria-valuemax={duration}
      aria-valuenow={currentTime}
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full cursor-pointer"
        style={{ height, width: "100%" }}
      />
      {fallbackImg && !peaks && (
        <img
          src={fallbackImg}
          alt="Waveform"
          className="absolute top-0 h-full max-w-none pointer-events-none opacity-90"
          style={{width:100*duration/(viewport?.span||duration||1)+"%",left:-100*(viewport?.start??0)/(viewport?.span||duration||1)+"%"}}
          draggable={false}
        />
      )}
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/20 pointer-events-none">
          <span className="text-xs font-mono text-white/70">Generating waveform…</span>
        </div>
      )}
      {error && (
        <div className="absolute bottom-1 left-1 right-1 rounded bg-[#DC2626]/20 border border-[#DC2626]/30 px-2 py-1 pointer-events-none">
          <span className="text-[11px] text-[#FCA5A5]">Waveform error: {error}</span>
        </div>
      )}
    </div>
  );
}
