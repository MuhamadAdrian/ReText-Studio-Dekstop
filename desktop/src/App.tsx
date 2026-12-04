import { useCallback, useEffect, useRef, useState } from "react";
import { useProjectStore } from "./stores/useProjectStore";
import { probeVideo, extractAudio } from "./lib/ffmpeg";
import { transcribe, cancelTranscribe } from "./lib/whisper";
import Waveform from "./components/Waveform";
import TimelineCanvas from "./components/TimelineCanvas";
import StylePanel from "./components/StylePanel";
import ModelDropdown from "./components/ModelDropdown";
import CaptionEditor from "./components/CaptionEditor";
import WindowControls from "./components/WindowControls";
import VideoPlayer from "./components/VideoPlayer";
import { exportVideo } from "./lib/exportVideo";
import { exportAss, exportSrt, downloadText } from "./lib/export";
import { saveProject, loadProjectFile } from "./lib/persistence";
import { isAndroidApp, saveAndroidDownload } from "./lib/platform";
import PreviewCanvas from "./components/PreviewCanvas";

const ACCEPTED_EXT = [".mp4", ".mov", ".mkv", ".webm"];
const MAX_SIZE_GB = 2;

function formatBytes(bytes: number) {
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}
function formatDuration(sec: number) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function App() {
  const project = useProjectStore((s) => s.project);
  const createProject = useProjectStore((s) => s.createProject);
  const setSegments = useProjectStore((s) => s.setSegments);
  const setTranscribing = useProjectStore((s) => s.setTranscribing);
  const selectedSegmentId = useProjectStore((s) => s.selectedSegmentId);
  const setSelectedSegment = useProjectStore((s) => s.setSelectedSegment);
  const deleteSegment = useProjectStore((s) => s.deleteSegment);
  const splitAt = useProjectStore((s) => s.splitAt);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const isTranscribing = useProjectStore((s) => s.isTranscribing);
  const [dragOver, setDragOver] = useState(false);
  const [probe, setProbe] = useState<null | { path: string; duration: number; width: number; height: number; fps: number; codec: string; size?: number }>(null);
  const [error, setError] = useState<string | null>(null);
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [inspector,setInspector]=useState(false);
  const [mobilePanel, setMobilePanel] = useState<"timeline" | "captions" | "style">("timeline");
  const [exporting,setExporting]=useState(false);
  const [exportMessage,setExportMessage]=useState("");
  const [viewport,setViewport]=useState<{start:number;span:number}>();
  const [currentTime, setCurrentTime] = useState(0);
  const [selectedModelPath, setSelectedModelPath] = useState<string | null>(null);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [videoSrc, setVideoSrc] = useState<string | undefined>(undefined);
  const [debugLog, setDebugLog] = useState<string[]>([]);
  const [showDebug, setShowDebug] = useState(true);
  const [debugEnabled, setDebugEnabled] = useState(() => {
    try { return localStorage.getItem("retext-debug-enabled") !== "false"; } catch { return true; }
  });
  const [debugPos, setDebugPos] = useState({ x: 16, y: 64 });
  const [isDraggingDebug, setIsDraggingDebug] = useState(false);
  const debugDragRef = useRef<{ dx: number; dy: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  // Keep previous src to avoid unnecessary set (prevents reload loop)
  const prevSrcRef = useRef<string | undefined>(undefined);
  const blobRef = useRef<string | undefined>(undefined);

  // Stable video src — only update when path/file actually changes, with proper blob cleanup
  useEffect(() => {
    let cancelled = false;
    let newUrl: string | undefined;
    let revokeThis: string | undefined;

    const resolve = async () => {
      if (!project) {
        if (blobRef.current) { try { URL.revokeObjectURL(blobRef.current); } catch {} blobRef.current = undefined; }
        if (!cancelled && prevSrcRef.current !== undefined) { prevSrcRef.current = undefined; setVideoSrc(undefined); }
        return;
      }
      // If we have a File (browser preview), prefer blob URL — works both in browser and Tauri
      if (droppedFile) {
        // Revoke old blob if exists and different file
        if (blobRef.current) { try { URL.revokeObjectURL(blobRef.current); } catch {} blobRef.current = undefined; }
        try {
          newUrl = URL.createObjectURL(droppedFile);
          revokeThis = newUrl;
          blobRef.current = newUrl;
        } catch { newUrl = undefined; }
        if (!cancelled && newUrl !== prevSrcRef.current) { prevSrcRef.current = newUrl; setVideoSrc(newUrl); }
        return;
      }
      // No file — need Tauri convertFileSrc if path looks like absolute
      if (project.videoPath.includes(":") || project.videoPath.includes("\\") || project.videoPath.startsWith("/")) {
        try {
          const tauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__ || (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
          if (tauri) {
            const { convertFileSrc } = await import("@tauri-apps/api/core");
            newUrl = convertFileSrc(project.videoPath);
          } else {
            // Browser without file — cannot display absolute path, show error helper
            newUrl = undefined;
          }
        } catch { newUrl = undefined; }
      } else {
        // Relative or just name — no src (should not happen without file)
        newUrl = undefined;
      }
      // Clear old blob if we switched to Tauri src
      if (blobRef.current && newUrl && !newUrl.startsWith("blob:")) {
        try { URL.revokeObjectURL(blobRef.current); } catch {}
        blobRef.current = undefined;
      }
      if (!cancelled && newUrl !== prevSrcRef.current) { prevSrcRef.current = newUrl; setVideoSrc(newUrl); }
    };
    resolve();
    return () => {
      cancelled = true;
      if (revokeThis) {
        // keep blob alive until next effect cleans; only revoke if orphaned
        // Don't revoke immediately if it's the current blobRef — let next run handle
      }
    };
  }, [project?.videoPath, droppedFile]);

  // Keep previewVideoRef in sync with actual video element (for PreviewCanvas — stable ref, no reload)
  useEffect(() => {
    const updateRef = () => {
      const v = document.querySelector("video") as HTMLVideoElement | null;
      if (v) previewVideoRef.current = v;
    };
    updateRef();
    const id = window.setInterval(updateRef, 600);
    return () => window.clearInterval(id);
  }, [videoSrc, project?.videoPath]);

  // Persist debug toggle
  useEffect(() => {
    try { localStorage.setItem("retext-debug-enabled", String(debugEnabled)); } catch {}
  }, [debugEnabled]);

  // Floating debug drag
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isDraggingDebug || !debugDragRef.current) return;
      setDebugPos({ x: e.clientX - debugDragRef.current.dx, y: e.clientY - debugDragRef.current.dy });
    };
    const onUp = () => setIsDraggingDebug(false);
    if (isDraggingDebug) {
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      return () => { window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
    }
  }, [isDraggingDebug]);

  // Toggle debug with Ctrl+Shift+D
  useEffect(() => {
    const onKeyDbg = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setDebugEnabled((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDbg);
    return () => window.removeEventListener("keydown", onKeyDbg);
  }, []);

  // Prevent browser Ctrl+Wheel zoom globally (so timeline zoom works)
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault();
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  // Comprehensive keyboard: block reload (Ctrl+R, F5, etc.), Space play without reset, S split, Del, Undo/Redo, Escape remove
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Block all reload shortcuts: Ctrl+R, Ctrl+Shift+R, F5, Ctrl+F5, Cmd+R (mac)
      const isReload =
        ( (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") ||
        e.key === "F5" ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "r");
      if (isReload) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        return;
      }
      // Do not interfere when typing in inputs/textareas/selects or contentEditable
      const target = e.target as HTMLElement | null;
      const isTyping = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable;
      if (isTyping) return;

      if (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        splitAt(currentTime);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (selectedSegmentId) { e.preventDefault(); deleteSegment(selectedSegmentId); }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault(); undo();
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey))) {
        e.preventDefault(); redo();
      } else if (e.code === "Space" || e.key === " ") {
        // Space play/pause — must not reset to 0, only toggle. Prevent scroll.
        const v = (previewVideoRef.current ?? document.querySelector("video")) as HTMLVideoElement | null;
        if (v) {
          e.preventDefault();
          e.stopPropagation();
          // Don't seek to 0 — just toggle, keep currentTime
          if (v.paused) v.play().catch(()=>{});
          else v.pause();
        }
      } else if (e.key === "Escape" && project && (e.ctrlKey || e.shiftKey)) {
        e.preventDefault();
        if (confirm("Remove video dari timeline?")) {
          useProjectStore.setState({ project: null, selectedSegmentId: null });
          setProbe(null);
          setDroppedFile(null);
          setVideoSrc(undefined);
          prevSrcRef.current = undefined;
          if (blobRef.current) { try { URL.revokeObjectURL(blobRef.current); } catch {} blobRef.current = undefined; }
          setCurrentTime(0);
        }
      }
    };
    // Use capture to block reload before browser
    window.addEventListener("keydown", onKey, { capture: true });
    document.addEventListener("keydown", onKey, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true } as never);
      document.removeEventListener("keydown", onKey, { capture: true } as never);
    };
  }, [currentTime, selectedSegmentId, splitAt, deleteSegment, undo, redo, project]);

  // Tauri drag-drop
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      try {
        const tauriApi = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
        if (!tauriApi) return;
        const { listen } = await import("@tauri-apps/api/event");
        const off = await listen<string[]>("tauri://drag-drop", async (e) => {
          const paths = e.payload as unknown as string[];
          if (paths?.[0]) await handlePath(paths[0]);
        });
        unlisten = off;
        const dropOff = await listen("tauri://drag-over", () => setDragOver(true));
        const leaveOff = await listen("tauri://drag-leave", () => setDragOver(false));
        const prev = unlisten;
        unlisten = () => { prev?.(); dropOff(); leaveOff(); };
      } catch {}
    })();
    return () => unlisten?.();
  }, []);

  const handlePath = useCallback(async (path: string, size?: number) => {
    setError(null);
    const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
    if (!path.startsWith("content://") && !ACCEPTED_EXT.includes(ext)) {
      setError(`Format tidak didukung: ${ext}. Gunakan MP4/MOV/MKV/WEBM`);
      return;
    }
    if (size && size > MAX_SIZE_GB * 1024 * 1024 * 1024) {
      setError(`File >${MAX_SIZE_GB}GB — transcribe akan lama, tetap dilanjutkan (FR1.3)`);
    }
    try {
      const meta = await probeVideo(path);
      const videoMeta = { duration: meta.duration || 0, width: meta.width, height: meta.height, fps: meta.fps, codec: meta.codec, path: meta.path, size };
      setProbe({ ...meta, size });
      if (isAndroidApp) setDroppedFile(null);
      createProject(meta.path, videoMeta, meta.title);
    } catch (e) { setError(String(e)); }
  }, [createProject]);

  const handleFileInput = async (f: File) => {
    setDroppedFile(f);
    const maybePath = (f as unknown as { path?: string }).path ?? f.name;
    await handlePath(maybePath, f.size);
  };

  const openDialog = async () => {
    try {
      const tauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
      if (tauri || "__TAURI_INTERNALS__" in window) {
        const { open } = await import("@tauri-apps/plugin-dialog");
        if (isAndroidApp) setDroppedFile(null);
        const selected = await open({ multiple: false, filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm"] }] });
        if (typeof selected === "string") await handlePath(selected);
        return;
      }
    } catch (e) { setError(`Dialog gagal: ${String(e)}`); }
    fileInputRef.current?.click();
  };

  const pushDebug = (msg: string) => {
    const line = `[${new Date().toLocaleTimeString()}] ${msg}`;
    console.log(line);
    setDebugLog((prev) => [...prev.slice(-60), line]);
  };

  const handleTranscribe = async () => {
    if (!project) { setError("Import video dulu"); return; }
    setTranscribeError(null);
    setDebugLog([]);
    setShowDebug(true);
    setTranscribing(true);
    const started = performance.now();
    const isTauriEnv = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    pushDebug(`▶ Generate start — isTauri=${isTauriEnv} video=${project.videoPath} duration=${probe?.duration ?? project.videoMeta.duration}s file=${droppedFile?.name ?? "—"} modelSelected=${selectedModelPath ?? "auto"}`);
    let androidWav: string | undefined;
    try {
      let wavPath: string;
      let tempDir: string;
      if (isTauriEnv) {
        const { appDataDir, join } = await import("@tauri-apps/api/path");
        tempDir = await join(await appDataDir(), "temp");
        pushDebug(`→ Tauri mode — tempDir=${tempDir} videoPath=${project.videoPath} file=${droppedFile?.name ?? "—"} size=${droppedFile?.size ?? "?"}`);
        // If we have a File blob (drag-drop/file picker in Tauri webview gives File, not absolute path), write it to temp first
        if (droppedFile && (!project.videoPath.includes(":") && !project.videoPath.includes("\\") && !project.videoPath.startsWith("/"))) {
          // videoPath is just filename (browser File), need to materialize to temp
          try {
            const { join } = await import("@tauri-apps/api/path");
            const tempVideoPath = await join(tempDir, droppedFile.name);
            pushDebug(`→ File mode — writing blob to temp ${tempVideoPath} (${(droppedFile.size/1024/1024).toFixed(1)} MB) ...`);
            const buf = await droppedFile.arrayBuffer();
            const { writeFile } = await import("@tauri-apps/plugin-fs");
            // Ensure temp dir exists
            try { const { mkdir } = await import("@tauri-apps/plugin-fs"); await mkdir(tempDir, { recursive: true }); } catch {}
            await writeFile(tempVideoPath, new Uint8Array(buf));
            pushDebug(`✓ File written, now extractAudio from temp file`);
            pushDebug(`→ extractAudio(${tempVideoPath}) ...`);
            wavPath = (await extractAudio(tempVideoPath, tempDir)) as string;
            pushDebug(`✓ extractAudio → ${wavPath}`);
          } catch (e) {
            const msg = String(e);
            pushDebug(`✗ File write/extract failed: ${msg}`);
            if (msg.includes("not allowed") || msg.includes("Permissions")) {
              throw new Error(`Gagal tulis file ke temp: ${msg} — FS permissions belum update. Tutup pnpm tauri:dev, jalankan lagi (Rust recompile capabilities). Pastikan src-tauri/capabilities/default.json sudah ada fs:allow-temp-write.`);
            }
            throw new Error(`Gagal tulis file: ${msg}`);
          }
        } else {
          pushDebug(`→ extractAudio(${project.videoPath}) ...`);
          try {
            wavPath = await extractAudio(project.videoPath, tempDir);
            if (isAndroidApp) androidWav = wavPath;
            pushDebug(`✓ extractAudio → ${wavPath}`);
          } catch (e) {
            const msg = String(e);
            pushDebug(`✗ extractAudio failed: ${msg}`);
            throw new Error(`Gagal extract audio: ${msg} — Pastikan ffmpeg ada di PATH atau sebagai sidecar. Cek terminal untuk detail.`);
          }
        }
        // List temp dir for debug
        try {
          const { readDir } = await import("@tauri-apps/plugin-fs");
          const entries = await readDir(tempDir);
          pushDebug(`→ temp dir ${entries.length} files: ${entries.slice(0,5).map((e:any)=>e.name).join(", ")}`);
        } catch (e) { pushDebug(`→ readDir temp failed: ${String(e)}`); }
      } else {
        pushDebug(`⚠ Browser preview (pnpm dev) — no Tauri, will use mock transcribe for demo`);
        // Browser preview: generate mock segments so UI not empty, but log clearly
        const dur = probe?.duration ?? project.videoMeta.duration ?? 6;
        const mockWords = ["Halo", "ini", "subtitle", "mock", "untuk", "preview", "browser", "tanpa", "Tauri"];
        const segs = [];
        let t = 0;
        const segCount = Math.max(1, Math.min(3, Math.ceil(dur / 2)));
        for (let s = 0; s < segCount; s++) {
          const wordsInSeg = s === segCount - 1 ? mockWords.slice(s * 3, s * 3 + 3) : mockWords.slice(s * 3, s * 3 + 3);
          if (wordsInSeg.length === 0) break;
          const segDur = dur / segCount;
          const segStart = s * segDur;
          const segEnd = segStart + segDur * 0.9;
          const words = wordsInSeg.map((txt, i) => {
            const wStart = segStart + (i * segDur) / wordsInSeg.length;
            const wEnd = wStart + segDur / wordsInSeg.length * 0.8;
            return { id: `w_mock_${s}_${i}`, text: txt, start: wStart, end: wEnd, confidence: 0.92 };
          });
          segs.push({ id: `s_mock_${s}`, words, start: segStart, end: segEnd });
        }
        pushDebug(`✓ Mock generated ${segs.length} segments (${segs.flatMap(s=>s.words).length} words) — run "pnpm tauri:dev" for real Whisper`);
        setSegments(segs as never);
        pushDebug(`✓ Done in ${(performance.now()-started).toFixed(0)}ms (mock)`);
        return;
      }
      let modelPath = selectedModelPath;
      if (!modelPath) {
        pushDebug(`→ No model selected, searching downloaded models...`);
        try {
          const { appDataDir, join } = await import("@tauri-apps/api/path");
          const base = await appDataDir();
          const modelsDir = await join(base, "models");
          pushDebug(`→ listModels(${modelsDir})`);
          const { listModels } = await import("./lib/whisper");
          const list = (await listModels(modelsDir)) as Array<{ path: string; downloaded: boolean; name: string }>;
          pushDebug(`→ listModels found ${list.length}: ${list.map(m=> `${m.name}${m.downloaded?"✓":"○"}`).join(", ")}`);
          const found = list.find((m) => m.downloaded) ?? list.find((m) => m.path.includes("tiny")) ?? list[0];
          modelPath = found?.path ?? await join(modelsDir, "ggml-tiny.bin");
          pushDebug(`→ auto-picked model: ${modelPath}`);
          if (!found?.downloaded) pushDebug(`⚠ Model belum downloaded — akan error, buka Model dropdown → Download dulu`);
        } catch (e) {
          pushDebug(`⚠ listModels failed: ${String(e)}`);
          throw new Error("Model lokal belum tersedia. Buka menu Model untuk mengunduhnya.");
        }
      } else {
        pushDebug(`→ using selected model: ${modelPath}`);
        // Fix fallback path if user selected while isTauri was still false (browser preview)
        if (modelPath.includes("browser preview") && isTauriEnv) {
          try {
            const { appDataDir, join } = await import("@tauri-apps/api/path");
            const base = await appDataDir();
            const actualDir = await join(base, "models");
            const filename = modelPath.split(/[\\/]/).pop() || "ggml-base.bin";
            const corrected = await join(actualDir, filename);
            pushDebug(`→ corrected fallback model path → ${corrected}`);
            modelPath = corrected;
          } catch (e) { pushDebug(`⚠ correct fallback failed: ${String(e)}`); }
        }
      }
      if (!isAndroidApp) {
      // Verify files exist before transcribe (helps debug 0 segments in 29ms)
      try {
        const { exists, stat } = await import("@tauri-apps/plugin-fs");
        const wavExists = await exists(wavPath);
        pushDebug(`→ wav exists=${wavExists} ${wavPath}`);
        if (wavExists) {
          try {
            const s = await stat(wavPath);
            const sz = (s as any).size;
            pushDebug(`→ wav size=${(sz/1024).toFixed(1)} KB`);
            if (sz < 1000) pushDebug(`⚠ WAV very small (<1KB), likely silent or ffmpeg failed`);
          } catch {}
        }
        const modelExists = await exists(modelPath!);
        pushDebug(`→ model exists=${modelExists} ${modelPath}`);
        if (modelExists) {
          try {
            const s = await stat(modelPath!);
            const sz = (s as any).size;
            const mb = (sz/1024/1024).toFixed(1);
            pushDebug(`→ model size=${mb} MB`);
            // Check expected sizes
            const expected = modelPath!.includes("medium") ? 350 : modelPath!.includes("small") ? 100 : modelPath!.includes("base") ? 74 : 39;
            if (parseFloat(mb) < expected * 0.8) pushDebug(`⚠ Model size ${mb} MB < expected ${expected} MB, mungkin download belum selesai / corrupt`);
          } catch {}
        }
        if (!modelExists) {
          pushDebug(`✗ Model file tidak ada — download dulu di Model dropdown!`);
          throw new Error(`Model not found: ${modelPath} — buka Model dropdown → Download dulu (tiny/base/small-q5_0).`);
        }
        if (!wavExists) {
          try {
            const { readDir } = await import("@tauri-apps/plugin-fs");
            const { dirname } = await import("@tauri-apps/api/path");
            const dir = await dirname(wavPath);
            const entries = await readDir(dir);
            pushDebug(`→ temp dir content: ${entries.map((e:any)=>e.name).join(", ")}`);
          } catch {}
          throw new Error(`WAV tidak ada di ${wavPath} — extractAudio gagal. Cek ffmpeg ada di PATH (ffmpeg -version) atau coba pnpm tauri:dev (bukan cargo run). File asal: ${project.videoPath}`);
        }
      } catch (e) {
        const msg = String(e);
        if (msg.includes("Model not found") || msg.includes("WAV tidak ada")) throw e;
        pushDebug(`→ fs check skip (browser preview): ${msg}`);
      }
      // Frontend WAV check via WebAudio (independent of Rust)
      try {
        const wavUrl = `asset://localhost/${wavPath.replace(/\\/g, "/")}`;
        // Try to fetch via convertFileSrc for browser preview, but in Tauri we can try to read via fetch
        let buf: ArrayBuffer | null = null;
        try {
          const { convertFileSrc } = await import("@tauri-apps/api/core");
          const url = convertFileSrc(wavPath);
          const r = await fetch(url);
          if (r.ok) buf = await r.arrayBuffer();
        } catch {}
        if (!buf) {
          // Fallback: try via fs readFile
          try {
            const { readFile } = await import("@tauri-apps/plugin-fs");
            const data = await readFile(wavPath);
            buf = (data as Uint8Array).buffer as ArrayBuffer;
          } catch {}
        }
        if (buf) {
          const AudioCtx = (window.AudioContext || (window as any).webkitAudioContext) as typeof AudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            if (ctx.state === "suspended") await ctx.resume();
            try {
              const decoded = await ctx.decodeAudioData(buf.slice(0));
              const ch = decoded.getChannelData(0);
              let max = 0, sum = 0;
              for (let i = 0; i < ch.length; i++) { const v = Math.abs(ch[i]); if (v > max) max = v; sum += ch[i]*ch[i]; }
              const rms = Math.sqrt(sum / ch.length);
              pushDebug(`→ frontend wav decode: duration=${decoded.duration.toFixed(1)}s max=${max.toFixed(4)} rms=${rms.toFixed(4)} ${max < 0.005 ? "⚠ SILENT" : "ok"}`);
              await ctx.close();
            } catch (e) { pushDebug(`→ frontend wav decode failed: ${String(e)}`); try { await ctx.close(); } catch {} }
          }
        }
      } catch (e) { pushDebug(`→ frontend wav check skip: ${String(e)}`); }

      }

      pushDebug(`→ transcribe(wav=${wavPath}, model=${modelPath}) ... (bisa 10-60s untuk video pendek) — pakai language=id (Indonesian, auto fallback)`);
      pushDebug(`→ cek terminal cargo (pnpm tauri:dev) untuk log Rust: "whisper wav stats" & "whisper raw segments"`);
      const res = (await transcribe({ wavPath, modelPath: modelPath!, language: "id" })) as { words: Array<{ text: string; start: number; end: number; confidence: number; id: string }>; segments: Array<{ id: string; words: Array<{ text: string; start: number; end: number; confidence: number; id: string }>; start: number; end: number }> };
      pushDebug(`✓ transcribe id: ${res.segments.length} seg, ${res.words.length} words in ${(performance.now()-started).toFixed(0)}ms`);
      if (res.segments.length === 0) {
        pushDebug("0 seg setelah deteksi dan penyaringan ucapan.");
        setTranscribeError("Tidak ada ucapan yang cukup jelas untuk ditranskripsikan.");
        setSegments([] as never);
        return;
      }
      setSegments(res.segments as never);
    } catch (e) {
      const msg = String(e);
      pushDebug(`✗ Error: ${msg}`);
      console.error("[Transcribe] error", e);
      // Friendly mapping
      let friendly = msg;
      if (msg.includes("Tauri not available")) friendly = "Tauri tidak tersedia — jalankan via `pnpm tauri:dev` (bukan `pnpm dev`). Di browser, Generate akan pakai mock (lihat Debug).";
      else if (msg.includes("Model not found")) friendly = msg + " → Buka Model dropdown → Download small-q5_0 dulu.";
      else if (msg.includes("Input not found") || msg.includes("WAV")) friendly = msg + " → Cek video path & ffmpeg extract.";
      setTranscribeError(friendly);
    } finally {
      pushDebug(`— finished in ${(performance.now()-started).toFixed(0)}ms`);
      if (androidWav) {
        const { remove } = await import("@tauri-apps/plugin-fs");
        await remove(androidWav).catch(() => {});
      }
      setTranscribing(false);
    }
  };

  const handleCancel = async () => {
    try { await cancelTranscribe(); setTranscribing(false); setTranscribeError("Cancelled — no corrupt state, temp cleaned"); } catch (e) { setTranscribeError(String(e)); }
  };

  const handleRemoveVideo = useCallback(() => {
    if (!project) return;
    if (confirm("Remove video dari timeline?")) {
      useProjectStore.setState({ project: null, selectedSegmentId: null });
      setProbe(null);
      setDroppedFile(null);
      setVideoSrc(undefined);
      prevSrcRef.current = undefined;
      if (blobRef.current) { try { URL.revokeObjectURL(blobRef.current); } catch {} blobRef.current = undefined; }
      setCurrentTime(0);
    }
  }, [project]);

  const vw = probe?.width ?? project?.videoMeta.width ?? 1920;
  const vh = probe?.height ?? project?.videoMeta.height ?? 1080;
  const isPortraitVideo = vh > vw;

  return (
    <div className="retext-editor h-screen overflow-hidden bg-background text-foreground flex flex-col select-none">
      <header data-tauri-drag-region className="topbar mobile-toolbar h-[48px] shrink-0 flex items-center justify-between px-3 border-b border-border sticky top-0 z-20">
        <div className="flex items-center gap-3" data-tauri-drag-region>
          <span className="font-bold tracking-tight text-sm">re-text</span>
          <span className="text-xs text-muted-foreground hidden sm:inline">Studio</span>
          {project && <span className="ml-2 text-xs font-mono text-muted-foreground truncate max-w-[200px] hidden md:inline" title={project.videoPath}>{project.title} • {project.videoMeta.width}x{project.videoMeta.height} • {formatDuration(probe?.duration ?? project.videoMeta.duration)}</span>}
        </div>
        <div className="flex items-center gap-1">
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/20 px-2 py-1 text-xs font-semibold">● 100% Offline • No Upload</span>
          <ModelDropdown selectedPath={selectedModelPath} onSelect={setSelectedModelPath} />
          <button onClick={() => setDebugEnabled((v) => !v)} className={`hidden sm:inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs ${debugEnabled ? "bg-amber-500/20 border-amber-500/30 text-amber-300" : "border-border hover:bg-white/5"}`} title="Toggle Debug (Ctrl+Shift+D)">{debugEnabled ? "🐛 Debug ON" : "🐛 Debug OFF"}</button>
          <button onClick={openDialog} className="inline-flex items-center rounded-md bg-[#EC4899] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#DB2777]">Import</button>
          {project && <button onClick={handleRemoveVideo} className="hidden sm:inline-flex items-center rounded-md border border-border px-2 py-1 text-xs hover:bg-white/5" title="Remove video (Ctrl+R blocked)">Remove</button>}
          <button className="hidden sm:block xl:hidden text-xs" onClick={()=>setInspector(v=>!v)}>Gaya</button>
          <button className="text-xs px-2" onClick={async()=>{try{
            const {open}=await import("@tauri-apps/plugin-dialog");
            const path=await open({filters:[{name:"Proyek",extensions:["retext"]}]});
            if(typeof path!=="string")return;
            const p=await loadProjectFile(path);
            if(!p.videoMeta || !Array.isArray(p.segments) || !p.globalStyle)throw Error("Format proyek tidak sesuai.");
            const meta=await probeVideo(p.videoPath);
            setDroppedFile(null);setProbe(meta);createProject(p.videoPath,meta);useProjectStore.setState({project:p});setCurrentTime(0);
          }catch(e){setError(String(e));}}}>Buka proyek</button>
          {project && <button className="text-xs px-2" onClick={()=>saveProject(project).catch(e=>setError(String(e)))}>Simpan</button>}
          {!isAndroidApp && <div className="hidden sm:block"><WindowControls /></div>}
        </div>
      </header>

      <input ref={fileInputRef} type="file" accept=".mp4,.mov,.mkv,.webm,video/*" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) await handleFileInput(f); e.target.value = ""; }} />

      <main className="retext-workspace flex-1 flex min-h-0">
        <aside className="w-[min(32vw,460px)] shrink-0 bg-card border-r border-border p-3 hidden lg:flex flex-col gap-2 overflow-auto">
          <p className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">Media Bin</p>
          {project ? (
            <div className="rounded-lg border border-border bg-[var(--color-bg-600)] p-2 space-y-1">
              <p className="text-sm font-medium truncate" title={project.videoPath}>{project.title}</p>
              <p className="text-xs font-mono text-muted-foreground">{probe?.width ?? project.videoMeta.width}x{probe?.height ?? project.videoMeta.height} • {probe?.codec ?? project.videoMeta.codec} • {formatDuration(probe?.duration ?? project.videoMeta.duration)}{probe?.size ? ` • ${formatBytes(probe.size)}` : ""}</p>
              <p className="text-[11px] text-muted-foreground truncate" title={project.videoPath}>{project.videoPath}</p>
              <button onClick={handleRemoveVideo} className="mt-1 w-full rounded bg-[#DC2626]/20 text-[#FCA5A5] py-1 text-xs hover:bg-[#DC2626]/30">Remove Video</button>
            </div>
          ) : (<p className="text-sm text-muted-foreground">Belum ada video. Drag-drop ke preview.</p>)}
          {error && <p className="text-xs text-[#DC2626] bg-[#DC2626]/10 border border-[#DC2626]/20 rounded p-2">{error}</p>}
          {project && <div className="min-h-0 flex-1"><CaptionEditor currentTime={currentTime} onSeek={(t)=>{ setCurrentTime(t); const v=(previewVideoRef.current ?? document.querySelector("video")) as HTMLVideoElement | null; if(v) v.currentTime=t; }} /></div>}
        </aside>

        <section className="retext-preview flex-1 flex flex-col items-center justify-center p-4 md:p-6 gap-3 bg-[var(--color-bg-800)] relative overflow-hidden" onDragOver={(e)=>{e.preventDefault();setDragOver(true);}} onDragLeave={()=>setDragOver(false)} onDrop={async(e)=>{e.preventDefault();setDragOver(false);const f=e.dataTransfer.files?.[0];if(f) await handleFileInput(f);}}>
          {dragOver && <div className="absolute inset-3 rounded-xl border-2 border-dashed border-[#EC4899] bg-[#EC4899]/10 backdrop-blur-sm flex items-center justify-center z-10 pointer-events-none"><p className="text-sm font-semibold text-[#EC4899]">Lepas untuk import</p></div>}
          <div className={`retext-video bg-black rounded-xl shadow-lg border border-border overflow-hidden relative flex items-center justify-center ${isPortraitVideo ? "w-full max-w-[420px]" : "w-full max-w-[720px]"}`} style={{ aspectRatio: `${vw}/${vh}`, maxHeight: isPortraitVideo ? "65vh" : "60vh", maxWidth: isPortraitVideo ? "420px" : "720px" }}>
            {project ? (
              <VideoPlayer src={videoSrc} videoPath={project.videoPath} file={droppedFile ?? undefined} onTimeUpdate={setCurrentTime} currentTime={currentTime} onLoadedMetadata={(dur,w,h)=>{
                const st=useProjectStore.getState(),current=st.project;
                if(!current || !Number.isFinite(dur) || !w || !h)return;
                if(current.videoMeta.width!==w || current.videoMeta.height!==h || Math.abs(current.videoMeta.duration-dur)>.01){
                  const videoMeta={...current.videoMeta,duration:dur,width:w,height:h};
                  useProjectStore.setState({project:{...current,videoMeta}});setProbe({...videoMeta,codec:videoMeta.codec??"unknown"});
                }
              }} />
            ) : (
              <div className="flex flex-col items-center gap-3 p-6 text-center w-full">
                <div className="h-12 w-12 rounded-full bg-white/5 border border-white/10 flex items-center justify-center text-lg">⬇</div>
                <p className="text-sm font-medium">Drop video untuk mulai</p>
                <p className="text-xs text-muted-foreground max-w-[320px]">Support MP4/MOV/MKV/WEBM hingga 2GB. Privacy-first: tidak di-upload.</p>
                <button onClick={openDialog} className="mt-1 inline-flex items-center rounded-md bg-white text-black px-4 py-2 text-sm font-semibold hover:bg-white/90">Pilih Video</button>
                <p className="text-[11px] font-mono text-muted-foreground">atau drag-drop</p>
              </div>
            )}
            {project && <div className="absolute inset-0 pointer-events-none"><PreviewCanvas videoRef={previewVideoRef} currentTime={currentTime} /></div>}
          </div>
          <div className="hidden sm:flex flex-wrap items-center justify-center gap-2 text-xs font-mono text-muted-foreground">
            <span>{project ? `${project.segments.length} seg • ${project.segments.flatMap((s)=>s.words).length} words` : "Belum ada transcript"}</span>
            <span className="opacity-30">•</span>
            <span>Model: {selectedModelPath ? selectedModelPath.split(/[\\/]/).pop() : "small-q5_0"}</span>
          </div>
          {project && (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button onClick={handleTranscribe} disabled={isTranscribing} className="inline-flex items-center gap-2 rounded-md bg-[#EC4899] px-4 py-2 text-sm font-semibold text-white hover:bg-[#DB2777] disabled:opacity-50">
                {isTranscribing ? <><span className="h-3 w-3 animate-spin rounded-full border-2 border-white border-t-transparent" /> Transcribing…</> : "Generate Subtitle"}
              </button>
              {!!project.segments.length && <select aria-label="Ekspor subtitle" value="" disabled={exporting} className="bg-card border border-border rounded px-2 py-1 text-xs" onChange={async e=>{
                const format=e.target.value;
                try{
                  if(format==="mp4"){setExporting(true);setExportMessage("");await exportVideo(project,setExportMessage);}
                  else if(format==="srt") {
                    const srt = exportSrt(project);
                    if (isAndroidApp) { await saveAndroidDownload("subtitle.srt", srt); setExportMessage("SRT tersimpan di Download."); }
                    else downloadText("subtitle.srt", srt);
                  }
                  else if(window.confirm("ASS menyimpan teks, timing, dan gaya dasar. Untuk posisi bebas, font impor, dan efek lengkap, gunakan MP4. Lanjutkan?")) {
                    const ass = exportAss(project);
                    if (isAndroidApp) { await saveAndroidDownload("subtitle.ass", ass); setExportMessage("ASS tersimpan di Download."); }
                    else downloadText("subtitle.ass", ass);
                  }
                }catch(err){setExportMessage(String(err));}finally{setExporting(false);}
              }}><option value="" disabled>Ekspor</option><option value="mp4">Video MP4</option><option value="srt">Subtitle SRT</option><option value="ass">Subtitle ASS</option></select>}
              {isTranscribing && <button onClick={handleCancel} className="rounded-md border border-amber-500/30 text-amber-400 px-3 py-2 text-xs hover:bg-amber-500/10">Cancel</button>}
              <button onClick={handleRemoveVideo} className="rounded-md border border-border px-3 py-2 text-xs hover:bg-white/5">Remove Video</button>
            </div>
          )}
          {exportMessage && <p role="status" className="text-xs">{exportMessage}</p>}
          {transcribeError && <p className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/20 rounded p-2 max-w-[720px] w-full text-center whitespace-pre-wrap">{transcribeError}</p>}
          {error && <p className="lg:hidden text-xs text-[#DC2626] bg-[#DC2626]/10 border border-[#DC2626]/20 rounded p-2 w-full max-w-[720px]">{error}</p>}
          {/* Debug panel now floating — see fixed panel below */}
        </section>

        <aside className={`w-[300px] shrink-0 bg-card border-l border-border flex-col min-h-0 overflow-auto xl:flex ${inspector?"fixed right-0 top-12 bottom-0 z-30 flex xl:static":"hidden"}`}>
          <button className="xl:hidden" onClick={()=>setInspector(false)}>Tutup panel</button>
          <StylePanel />
        </aside>
      </main>

      <nav aria-label="Panel editor" className="mobile-editor-tabs">
        {([["timeline","Timeline"],["captions","Subtitle"],["style","Gaya"]] as const).map(([panel, label]) => (
          <button key={panel} type="button" aria-pressed={mobilePanel === panel} onClick={() => setMobilePanel(panel)}>{label}</button>
        ))}
      </nav>
      <footer data-mobile-panel={mobilePanel} className="retext-bottom h-[240px] shrink-0 bg-[var(--color-bg-600)] border-t border-border p-2 flex gap-2">
        <div className="retext-timeline flex-1 min-w-0 flex flex-col gap-2 min-h-0">
          <Waveform viewport={viewport} videoPath={project?.videoPath} file={droppedFile ?? undefined} duration={probe?.duration ?? project?.videoMeta.duration ?? 0} currentTime={currentTime} height={44} onSeek={(t)=>{ setCurrentTime(t); const v=(previewVideoRef.current ?? document.querySelector("video")) as HTMLVideoElement | null; if(v) v.currentTime=t; }} />
          <div className="flex-1 min-h-0">
            <TimelineCanvas onViewport={setViewport} segments={project?.segments ?? []} duration={probe?.duration ?? project?.videoMeta.duration ?? 0} currentTime={currentTime} selectedId={selectedSegmentId} onSeek={(t)=>{ setCurrentTime(t); const v=(previewVideoRef.current ?? document.querySelector("video")) as HTMLVideoElement | null; if(v) v.currentTime=t; }} onSelectSegment={setSelectedSegment} height={118} />
          </div>
          <div className="hidden sm:flex items-center justify-between text-xs text-muted-foreground px-1">
            <span>{project ? `Project: ${project.id} • ${project.segments.length} seg` : "Import video dulu"} {project && project.segments.some((s)=>s.words.some((w)=>w.confidence<0.6)) && <span className="ml-2 inline-flex rounded bg-amber-400 text-black px-1.5 py-0.5 text-[10px]">low conf yellow</span>}</span>
            <span className="hidden sm:inline">Drag tepi/body segmen • 🧲 snap playhead • scrollbar/wheel geser • S split • Del • Ctrl+Z/Y • Space</span>
          </div>
        </div>
        {project && (
          <div className="retext-captions flex-1 min-w-0 min-h-0 lg:hidden">
            <CaptionEditor currentTime={currentTime} onSeek={(t)=>{ setCurrentTime(t); const v=(previewVideoRef.current ?? document.querySelector("video")) as HTMLVideoElement | null; if(v) v.currentTime=t; }} />
          </div>
        )}
        {mobilePanel === "style" && <div className="mobile-style-panel"><StylePanel /></div>}
      </footer>

      {/* Floating Debug Panel — draggable, toggleable */}
      {debugEnabled && debugLog.length > 0 && (
        <div
          className="hidden sm:flex fixed z-50 rounded-xl border border-border bg-[#0F172A] shadow-2xl overflow-hidden flex-col"
          style={{ left: debugPos.x, top: debugPos.y, width: 520, maxHeight: 380 }}
        >
          <div
            className="flex items-center justify-between px-3 py-2 border-b border-border bg-white/[0.04] cursor-move select-none"
            onMouseDown={(e) => {
              setIsDraggingDebug(true);
              debugDragRef.current = { dx: e.clientX - debugPos.x, dy: e.clientY - debugPos.y };
            }}
          >
            <span className="text-xs font-semibold flex items-center gap-2">🔍 Debug Generate {isTranscribing && <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />}<span className="text-[10px] font-normal text-muted-foreground hidden sm:inline">— drag di sini • Ctrl+Shift+D</span></span>
            <div className="flex items-center gap-1">
              <button onClick={() => { navigator.clipboard.writeText(debugLog.join("\n")).catch(()=>{}); }} className="text-[11px] px-2 py-1 rounded bg-white/5 hover:bg-white/10">Copy</button>
              <button onClick={() => setDebugLog([])} className="text-[11px] px-2 py-1 rounded bg-white/5 hover:bg-white/10">Clear</button>
              <button onClick={() => setShowDebug((v) => !v)} className="text-[11px] px-2 py-1 rounded border border-border hover:bg-white/5">{showDebug ? "Hide" : "Show"}</button>
              <button onClick={() => setDebugEnabled(false)} className="text-[11px] px-2 py-1 rounded bg-[#DC2626]/20 text-[#FCA5A5] hover:bg-[#DC2626]/30" title="Matikan debug (Ctrl+Shift+D)">✕</button>
            </div>
          </div>
          {showDebug ? (
            <pre className="flex-1 overflow-auto p-3 text-[11px] font-mono leading-relaxed text-white/80 whitespace-pre-wrap max-h-[240px]">{debugLog.join("\n")}</pre>
          ) : (
            <div className="px-3 py-2 text-[11px] font-mono text-muted-foreground truncate">{debugLog[debugLog.length - 1]}</div>
          )}
          <div className="px-3 py-1.5 bg-amber-500/5 border-t border-amber-500/10 text-[11px] text-amber-200/70">
            Tips: <code className="bg-black/40 px-1 rounded">pnpm tauri:dev</code> untuk Whisper asli. <code className="bg-black/40 px-1 rounded">pnpm dev</code> hanya mock. <code className="bg-black/40 px-1 rounded">cargo tauri dev</code> sama dengan `pnpm tauri:dev` (pnpm hanya bungkus `cargo tauri dev` + Vite). Pastikan model <b>small-q5_0</b> sudah <b>Download</b>.
          </div>
        </div>
      )}
      {!debugEnabled && debugLog.length > 0 && (
        <button onClick={() => setDebugEnabled(true)} className="hidden sm:block fixed bottom-4 right-4 z-40 rounded-full bg-amber-500 text-black px-3 py-1.5 text-xs font-semibold shadow-lg hover:bg-amber-400">🐛 Show Debug ({debugLog.length})</button>
      )}
    </div>
  );
}
