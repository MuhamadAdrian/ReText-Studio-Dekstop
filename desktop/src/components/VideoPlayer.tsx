import { useCallback, useEffect, useRef, useState } from "react";

interface VideoPlayerProps {
  src?: string; // already resolved via convertFileSrc or objectURL
  videoPath?: string;
  file?: File;
  onTimeUpdate?: (t: number) => void;
  onLoadedMetadata?: (duration: number, width: number, height: number) => void;
  currentTime?: number; // for seek sync
}

export default function VideoPlayer({ src, videoPath, file, onTimeUpdate, onLoadedMetadata, currentTime }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [isPortrait, setIsPortrait] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [localTime, setLocalTime] = useState(0);
  const [blobUrl, setBlobUrl] = useState<string | undefined>(undefined);

  // Stable src handling — create blob URL only via effect, not useMemo side-effect
  // Priority: src (Tauri convertFileSrc) > blobUrl from file > undefined
  useEffect(() => {
    if (src) {
      // If src provided, clear any old blob URL
      if (blobUrl && blobUrl.startsWith("blob:")) {
        try { URL.revokeObjectURL(blobUrl); } catch {}
        setBlobUrl(undefined);
      }
      return;
    }
    if (file) {
      let url: string | undefined;
      try { url = URL.createObjectURL(file); setBlobUrl(url); } catch { setBlobUrl(undefined); }
      return () => {
        if (url && url.startsWith("blob:")) try { URL.revokeObjectURL(url); } catch {}
      };
    }
    // No src/file — clear blob
    if (blobUrl && blobUrl.startsWith("blob:")) {
      try { URL.revokeObjectURL(blobUrl); } catch {}
      setBlobUrl(undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, file]);

  const memoSrc = src ?? blobUrl ?? (videoPath && !src && !file ? undefined : undefined);

  // Keep volume/mute in sync
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.volume = isMuted ? 0 : volume;
      videoRef.current.muted = isMuted;
    }
  }, [volume, isMuted]);

  const handleLoadedMetadata = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    setDuration(v.duration || 0);
    setIsPortrait(v.videoHeight > v.videoWidth);
    onLoadedMetadata?.(v.duration, v.videoWidth, v.videoHeight);
  }, [onLoadedMetadata]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);
    const onTime = () => {
      const t = v.currentTime;
      setLocalTime(t);
      onTimeUpdate?.(t);
    };
    const onEnded = () => setIsPlaying(false);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("loadedmetadata", handleLoadedMetadata);
    v.addEventListener("ended", onEnded);
    // If metadata already loaded (e.g., src changed but video cached)
    if (v.readyState >= 1) handleLoadedMetadata();
    return () => {
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("loadedmetadata", handleLoadedMetadata);
      v.removeEventListener("ended", onEnded);
    };
  }, [handleLoadedMetadata, onTimeUpdate]);

  // Sync external currentTime → video (for waveform seek) without reload, with threshold
  const isSeekingRef = useRef(false);
  useEffect(() => {
    const v = videoRef.current;
    if (!v || currentTime === undefined) return;
    if (isSeekingRef.current) return;
    if (Math.abs(v.currentTime - currentTime) > 0.25) {
      isSeekingRef.current = true;
      v.currentTime = currentTime;
      setLocalTime(currentTime);
      // release flag after seek settles
      setTimeout(() => { isSeekingRef.current = false; }, 120);
    }
  }, [currentTime]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(()=>{});
    else v.pause();
  }, []);

  const handleSeek = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const t = Number(e.target.value);
    isSeekingRef.current = true;
    if (videoRef.current) videoRef.current.currentTime = t;
    setLocalTime(t);
    onTimeUpdate?.(t);
    setTimeout(() => { isSeekingRef.current = false; }, 150);
  }, [onTimeUpdate]);

  // Click on video to toggle play
  const handleVideoClick = useCallback(() => { togglePlay(); }, [togglePlay]);

  if (!memoSrc) {
    return <div className="w-full h-full bg-black flex items-center justify-center text-xs text-muted-foreground">No video</div>;
  }

  return (
    <div className={`relative w-full h-full bg-black flex items-center justify-center overflow-hidden group ${isPortrait ? "p-1" : ""}`}>
      <video
        ref={videoRef}
        src={memoSrc}
        className={`max-w-full max-h-full object-contain select-none ${isPortrait ? "max-h-[65vh] w-auto mx-auto" : "w-full h-full"}`}
        controls={false}
        playsInline
        preload="metadata"
        controlsList="nodownload noremoteplayback noplaybackrate"
        disablePictureInPicture
        onClick={handleVideoClick}
        tabIndex={-1}
      />
      {/* Custom controls overlay — no 3-dots */}
      <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent p-2.5 flex items-center gap-2.5 opacity-100 group-hover:opacity-100 transition-opacity">
        <button
          onClick={togglePlay}
          className="h-8 w-8 rounded-full bg-white text-black flex items-center justify-center text-[11px] hover:bg-white/90 shrink-0"
          aria-label={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor"><rect x="1" y="1" width="3" height="8" rx="0.5"/><rect x="6" y="1" width="3" height="8" rx="0.5"/></svg>
          ) : (
            <svg width="10" height="10" viewBox="0 0 10 10" fill="currentColor" className="ml-0.5"><path d="M1 1.2 L8.5 5 L1 8.8 Z"/></svg>
          )}
        </button>
        <span className="text-[11px] font-mono text-white/90 tabular-nums shrink-0">{formatTime(localTime)} / {formatTime(duration)}</span>
        <input
          type="range"
          min={0}
          max={duration || 100}
          step={0.05}
          value={Math.min(localTime, duration || 100)}
          onChange={handleSeek}
          onPointerDown={() => { isSeekingRef.current = true; }}
          onPointerUp={() => setTimeout(()=>{ isSeekingRef.current=false; }, 100)}
          className="flex-1 accent-[#EC4899] h-1 cursor-pointer"
          aria-label="Seek"
        />
        <button
          onClick={() => setIsMuted(v => !v)}
          className="h-7 w-7 rounded flex items-center justify-center text-white hover:bg-white/10 shrink-0"
          title={isMuted ? "Unmute" : "Mute"}
        >
          <span className="text-xs">{isMuted || volume===0 ? "🔇" : volume < 0.5 ? "🔈" : "🔊"}</span>
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={isMuted ? 0 : volume}
          onChange={(e)=>{ setIsMuted(false); setVolume(Number(e.target.value)); }}
          className="w-16 accent-white h-1 cursor-pointer hidden sm:block"
          aria-label="Volume"
        />
      </div>
      {isPortrait && (
        <span className="absolute top-2 right-2 rounded-full bg-white/10 backdrop-blur border border-white/10 px-2 py-0.5 text-[10px] text-white/70">9:16 Portrait</span>
      )}
    </div>
  );
}

function formatTime(s: number) {
  if (!isFinite(s) || s < 0) return "0:00";
  const m = Math.floor(s/60), sec = Math.floor(s%60);
  return `${m}:${String(sec).padStart(2,"0")}`;
}
