import { useCallback, useEffect, useRef, useState } from "react";
import type { Segment } from "@re-text/core";
import { useProjectStore } from "../stores/useProjectStore";

// Edge handle width (px) for resize drags + pill band for hit-testing.
const EDGE_PX = 7;
const PILL_TOP = 20;
const PILL_BOTTOM = 72;

interface TimelineCanvasProps {
  segments: Segment[];
  duration: number;
  currentTime: number;
  onSeek: (t: number) => void;
  onSelectSegment?: (id: string | null) => void;
  selectedId?: string | null;
  onViewport?: (view: {start:number; span:number}) => void;
  height?: number;
}

// Virtualized canvas timeline: ruler + playhead #EC4899 + segment pills
export default function TimelineCanvas({
  segments,
  duration,
  currentTime,
  onSeek,
  onSelectSegment,
  selectedId,
  onViewport,
  height = 180,
}: TimelineCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1); // 1 = fit duration, >1 zoom in
  const [scrollX, setScrollX] = useState(0);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [containerW, setContainerW] = useState(0);

  // Direct-manipulation drag: resize segment edges / move body, Filmora-style.
  // History is snapshotted once on first actual move → whole drag = 1 undo entry.
  const dragRef = useRef<null | {
    mode: "left" | "right" | "move";
    segId: string;
    origStart: number;
    origEnd: number;
    grabDelta: number;
    snapTime: number | null;
    mouseX: number;
    committed: boolean;
    startX: number;
    // Playhead frozen at grab time: a moving needle must never be a snap
    // target, otherwise the segment sticks to it instead of the mouse.
    playheadAtGrab: number;
  }>(null);
  const drawRef = useRef<() => void>(() => {});
  const sbDragRef = useRef<null | { startX: number; startScroll: number }>(null);
  const beginEdit = useProjectStore((s) => s.beginEdit);
  const resizeLive = useProjectStore((s) => s.resizeSegmentLive);
  const moveToLive = useProjectStore((s) => s.moveSegmentTo);

  // Pixels per second: base is containerWidth / duration, multiplied by zoom
  // Zoom range: 1s window (max zoom) to 10m window (min zoom) — spec 1s-10m
  // For duration 60s, zoom 1 = 60s fits, zoom 60 = 1s window
  const getPps = useCallback((containerW: number) => {
    if (duration <= 0) return 100;
    const base = containerW / duration;
    // zoom 1..60 where 60 => 1s window
    return base * zoom;
  }, [duration, zoom]);

  useEffect(() => {
    if (duration > 0 && containerW > 0) onViewport?.({start: scrollX/getPps(containerW), span: duration/zoom});
  }, [onViewport, duration, containerW, scrollX, zoom, getPps]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = container.getBoundingClientRect();
    const w = rect.width;
    const h = height;
    const pps = getPps(w);
    const totalW = duration * pps;
    const visibleW = w;

    // Set canvas size
    const canvasW = Math.floor(w * dpr);
    const canvasH = Math.floor(h * dpr);
    if (canvas.width !== canvasW || canvas.height !== canvasH) {
      canvas.width = canvasW;
      canvas.height = canvasH;
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Background
    ctx.fillStyle = "#0F172A";
    ctx.fillRect(0, 0, w, h);

    // Ruler (top 20px)
    const rulerH = 20;
    ctx.fillStyle = "#1e293b";
    ctx.fillRect(0, 0, w, rulerH);
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.beginPath();
    ctx.moveTo(0, rulerH);
    ctx.lineTo(w, rulerH);
    ctx.stroke();

    // Ruler ticks and labels — adaptive step based on pps
    const visibleStart = scrollX;
    const visibleEnd = scrollX + visibleW;
    // Choose tick step: 0.5s, 1s, 5s, 10s, 30s, 60s
    const secPerPx = 1 / pps;
    const targetTickPx = 80;
    const secPerTick = Math.max(0.5, Math.pow(10, Math.round(Math.log10(targetTickPx * secPerPx))));
    let step = 1;
    if (secPerTick <= 0.7) step = 0.5;
    else if (secPerTick <= 1.5) step = 1;
    else if (secPerTick <= 7) step = 5;
    else if (secPerTick <= 15) step = 10;
    else if (secPerTick <= 45) step = 30;
    else step = 60;

    ctx.fillStyle = "#94A3B8";
    ctx.font = "10px JetBrains Mono, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const startTick = Math.floor(visibleStart / pps / step) * step;
    const endTick = Math.ceil(visibleEnd / pps / step) * step;
    for (let t = startTick; t <= endTick; t += step) {
      if (t < 0 || t > duration) continue;
      const x = t * pps - scrollX;
      if (x < 0 || x > w) continue;
      const isMajor = t % (step * 5) === 0 || step >= 10;
      const tickH = isMajor ? 8 : 4;
      ctx.strokeStyle = isMajor ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.15)";
      ctx.beginPath();
      ctx.moveTo(x, rulerH);
      ctx.lineTo(x, rulerH - tickH);
      ctx.stroke();
      if (isMajor) {
        const mm = Math.floor(t / 60);
        const ss = Math.floor(t % 60);
        const label = `${mm}:${String(ss).padStart(2, "0")}`;
        ctx.fillText(label, x, rulerH / 2);
      }
    }

    // Segment pills — virtualized: only visible segments
    const pillY = rulerH + 8;
    const pillH = 28;
    const pillRadius = 6;

    // Find visible segments via binary search on start
    // For 10k segments, we filter visible: segEnd >= visibleStart/pps && segStart <= visibleEnd/pps
    const visibleStartSec = visibleStart / pps;
    const visibleEndSec = visibleEnd / pps;
    let visibleCount = 0;
    for (const seg of segments) {
      if (seg.end < visibleStartSec || seg.start > visibleEndSec) continue;
      visibleCount++;
      if (visibleCount > 2000) break; // cap for performance, but 10k should still be ok with culling
      const x = seg.start * pps - scrollX;
      const segW = Math.max(4, (seg.end - seg.start) * pps);
      if (x + segW < 0 || x > w) continue;

      const isSelected = seg.id === selectedId;
      ctx.fillStyle = isSelected ? "#EC4899" : "#2563EB";
      // Shadow for selected
      if (isSelected) {
        ctx.shadowColor = "rgba(236,72,153,0.5)";
        ctx.shadowBlur = 8;
      } else {
        ctx.shadowBlur = 0;
      }
      // Rounded rect
      const rx = Math.max(0, Math.min(pillRadius, segW / 2, pillH / 2));
      ctx.beginPath();
      if ((ctx as unknown as { roundRect: unknown }).roundRect) {
        (ctx as unknown as { roundRect: (x: number, y: number, w: number, h: number, r: number) => void }).roundRect(x, pillY, segW, pillH, rx);
      } else {
        // fallback
        ctx.moveTo(x + rx, pillY);
        ctx.lineTo(x + segW - rx, pillY);
        ctx.quadraticCurveTo(x + segW, pillY, x + segW, pillY + rx);
        ctx.lineTo(x + segW, pillY + pillH - rx);
        ctx.quadraticCurveTo(x + segW, pillY + pillH, x + segW - rx, pillY + pillH);
        ctx.lineTo(x + rx, pillY + pillH);
        ctx.quadraticCurveTo(x, pillY + pillH, x, pillY + pillH - rx);
        ctx.lineTo(x, pillY + rx);
        ctx.quadraticCurveTo(x, pillY, x + rx, pillY);
      }
      ctx.fill();
      ctx.shadowBlur = 0;

      // Resize handles on the selected pill: white grips left/right with
      // pink markers so it's obvious the edges can be dragged.
      if (isSelected) {
        const hw = 7;
        const hy = pillY + 5;
        const hh = pillH - 10;
        ctx.fillStyle = "rgba(255,255,255,0.95)";
        ctx.fillRect(x - 1, hy, hw, hh);
        ctx.fillRect(x + segW - hw + 1, hy, hw, hh);
        ctx.fillStyle = "#EC4899";
        const grip = (gx: number) => {
          ctx.fillRect(gx - 1.5, pillY + pillH / 2 - 5, 1.5, 10);
          ctx.fillRect(gx + 0.5, pillY + pillH / 2 - 5, 1.5, 10);
        };
        grip(x + hw / 2 - 1);
        grip(x + segW - hw / 2 + 1);
      }

      // Text inside pill (if wide enough)
      if (segW > 40) {
        const text = seg.words.map((w) => w.text).join(" ");
        ctx.fillStyle = "white";
        ctx.font = "11px Inter, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        // Clip
        ctx.save();
        ctx.beginPath();
        (ctx as unknown as { roundRect: unknown }).roundRect
          ? (ctx as unknown as { roundRect: (x: number, y: number, w: number, h: number, r: number) => void }).roundRect(x, pillY, segW, pillH, rx)
          : ctx.rect(x, pillY, segW, pillH);
        ctx.clip();
        // Truncate
        let display = text;
        if (ctx.measureText(display).width > segW - 12) {
          while (display.length > 0 && ctx.measureText(display + "…").width > segW - 12) {
            display = display.slice(0, -1);
          }
          display += "…";
        }
        ctx.fillText(display, x + (isSelected ? 10 : 6), pillY + pillH / 2);
        ctx.restore();
      }
    }

    // Drag snap indicator + time tooltip (Filmora-style feedback)
    const drag = dragRef.current;
    if (drag && drag.committed) {
      if (drag.snapTime !== null) {
        const sx = drag.snapTime * pps - scrollX;
        if (sx >= 0 && sx <= w) {
          ctx.save();
          ctx.strokeStyle = "#22D3EE";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 4]);
          ctx.beginPath();
          ctx.moveTo(sx, rulerH);
          ctx.lineTo(sx, h);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "#22D3EE";
          ctx.font = "10px JetBrains Mono, monospace";
          ctx.textAlign = "center";
          ctx.textBaseline = "top";
          ctx.fillText("🧲 " + drag.snapTime.toFixed(2) + "s", Math.min(Math.max(sx, 44), w - 44), 2);
          ctx.restore();
        }
      }
      const dseg = segments.find((s) => s.id === drag.segId);
      if (dseg) {
        const label = drag.mode === "left" ? `◂ ${dseg.start.toFixed(2)}s` : drag.mode === "right" ? `${dseg.end.toFixed(2)}s ▸` : `${dseg.start.toFixed(2)} → ${dseg.end.toFixed(2)}`;
        ctx.save();
        ctx.font = "10px JetBrains Mono, monospace";
        const tw = ctx.measureText(label).width + 14;
        const bx = Math.min(Math.max(drag.mouseX - tw / 2, 4), w - tw - 4);
        const by = Math.max(2, pillY - 24);
        ctx.fillStyle = "rgba(236,72,153,0.95)";
        ctx.fillRect(bx, by, tw, 18);
        ctx.fillStyle = "white";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, bx + tw / 2, by + 9);
        ctx.restore();
      }
    }

    // Playhead #EC4899 2px glow
    const playX = currentTime * pps - scrollX;
    if (playX >= 0 && playX <= w) {
      ctx.strokeStyle = "#EC4899";
      ctx.lineWidth = 2;
      ctx.shadowColor = "rgba(236,72,153,0.6)";
      ctx.shadowBlur = 6;
      ctx.beginPath();
      ctx.moveTo(playX, 0);
      ctx.lineTo(playX, h);
      ctx.stroke();
      ctx.shadowBlur = 0;
      // Triangle top
      ctx.fillStyle = "#EC4899";
      ctx.beginPath();
      ctx.moveTo(playX - 6, 0);
      ctx.lineTo(playX + 6, 0);
      ctx.lineTo(playX, 8);
      ctx.closePath();
      ctx.fill();
      // Dot at pill row
      ctx.beginPath();
      ctx.arc(playX, pillY + pillH / 2, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Hover indicator
    if (hoverX !== null) {
      ctx.strokeStyle = "rgba(255,255,255,0.2)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hoverX, 0);
      ctx.lineTo(hoverX, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [segments, duration, currentTime, scrollX, zoom, selectedId, height, hoverX, getPps]);

  useEffect(() => {
    draw();
  }, [draw]);

  // Keep manual-redraw ref fresh for drag updates between renders.
  useEffect(() => {
    drawRef.current = draw;
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      setContainerW(el.clientWidth);
      draw();
    });
    ro.observe(el);
    setContainerW(el.clientWidth);
    return () => ro.disconnect();
  }, [draw]);

  // Auto-scroll to keep playhead visible
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const w = container.clientWidth;
    const pps = getPps(w);
    const playX = currentTime * pps;
    const visibleStart = scrollX;
    const visibleEnd = scrollX + w;
    const padding = 80;
    if (playX < visibleStart + padding) {
      setScrollX(Math.max(0, playX - padding));
    } else if (playX > visibleEnd - padding) {
      setScrollX(playX - w + padding);
    }
  }, [currentTime, getPps]);

  const handleWheel = useCallback((e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const w = rect.width;
      const mouseX = e.clientX - rect.left;
      const oldPps = getPps(w);
      const mouseTime = (mouseX + scrollX) / oldPps;
      const delta = -e.deltaY * 0.01;
      const factor = 1 + delta * 0.15; // more responsive
      setZoom((z) => {
        const nz = Math.min(60, Math.max(1, z * factor));
        // Adjust scroll to keep mouseTime under cursor
        const newBase = w / (duration || 1);
        const newPps = newBase * nz;
        const newScroll = Math.max(0, Math.min(Math.max(0, duration * newPps - w), mouseTime * newPps - mouseX));
        // Defer scroll update to next tick to avoid setState during render
        setTimeout(() => setScrollX(newScroll), 0);
        return nz;
      });
    } else {
      // Horizontal scroll (wheel / shift+wheel / touchpad). preventDefault so the
      // page doesn't scroll vertically at the same time (listener is non-passive).
      e.preventDefault();
      const container = containerRef.current;
      if (!container) return;
      const w = container.clientWidth;
      const pps = getPps(w);
      const maxScroll = Math.max(0, duration * pps - w);
      setScrollX((s) => Math.min(maxScroll, Math.max(0, s + e.deltaX + e.deltaY)));
    }
  }, [duration, getPps, scrollX]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.addEventListener("wheel", handleWheel, { passive: false });
    return () => el.removeEventListener("wheel", handleWheel);
  }, [handleWheel]);

  const hitSegment = useCallback((x: number, pps: number, scX: number) => {
    for (const seg of segments) {
      const sx = seg.start * pps - scX;
      const sw = Math.max(4, (seg.end - seg.start) * pps);
      if (x >= sx - 3 && x <= sx + sw + 3) {
        const edge = x <= sx + EDGE_PX ? "left" : x >= sx + sw - EDGE_PX ? "right" : "body";
        return { seg, edge: edge as "left" | "right" | "body" };
      }
    }
    return null;
  }, [segments]);

  // Snap threshold: 6px clamped to [0.02s, 0.2s] so it stays sane at any zoom.
  const snapThreshold = useCallback((pps: number) => Math.min(0.2, Math.max(0.02, 6 / pps)), []);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget as HTMLDivElement;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const pps = getPps(rect.width);
    const t = (x + scrollX) / pps;
    const inPillBand = y >= PILL_TOP && y <= PILL_BOTTOM;
    const hit = inPillBand ? hitSegment(x, pps, scrollX) : null;
    if (hit && (hit.edge === "left" || hit.edge === "right")) {
      // Edge resize drag — no seek, select only. History on first move.
      dragRef.current = { mode: hit.edge, segId: hit.seg.id, origStart: hit.seg.start, origEnd: hit.seg.end, grabDelta: 0, snapTime: null, mouseX: x, committed: false, startX: x, playheadAtGrab: currentTime };
      if (onSelectSegment) onSelectSegment(hit.seg.id);
      try { el.setPointerCapture(e.pointerId); } catch {}
      el.style.cursor = "ew-resize";
      return;
    }
    if (hit) {
      // Body: prepare move-drag (plain click still just seeks+selects).
      dragRef.current = { mode: "move", segId: hit.seg.id, origStart: hit.seg.start, origEnd: hit.seg.end, grabDelta: t - hit.seg.start, snapTime: null, mouseX: x, committed: false, startX: x, playheadAtGrab: currentTime };
      try { el.setPointerCapture(e.pointerId); } catch {}
    }
    onSeek(Math.max(0, Math.min(duration, t)));
    if (onSelectSegment) onSelectSegment(hit ? hit.seg.id : null);
  }, [onSeek, duration, scrollX, segments, onSelectSegment, getPps, hitSegment, currentTime]);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const el = e.currentTarget as HTMLDivElement;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setHoverX(x);
    const pps = getPps(rect.width);
    const drag = dragRef.current;
    if (!drag) {
      const inPillBand = y >= PILL_TOP && y <= PILL_BOTTOM;
      const hit = inPillBand ? hitSegment(x, pps, scrollX) : null;
      el.style.cursor = !hit ? "" : hit.edge === "body" ? "move" : "ew-resize";
      return;
    }
    const tRaw = Math.max(0, Math.min(duration, (x + scrollX) / pps));
    if (!drag.committed && Math.abs(x - drag.startX) <= 3) { drag.mouseX = x; return; }
    if (!drag.committed) { drag.committed = true; beginEdit(); }
    const thr = snapThreshold(pps);
    // Neighbor edges are always snap targets. The playhead is frozen at its
    // grab-time position (a live needle would drag the segment with it).
    const neighborEdges: number[] = [];
    for (const s of segments) {
      if (s.id === drag.segId) continue;
      neighborEdges.push(s.start, s.end);
    }
    drag.mouseX = x;
    if (drag.mode === "left" || drag.mode === "right") {
      // Edge trim: snapping to the (frozen) playhead is desired here.
      const cands = [drag.playheadAtGrab, ...neighborEdges];
      let best: number | null = null;
      let bd = thr;
      for (const c of cands) {
        const d = Math.abs(tRaw - c);
        if (d < bd) { bd = d; best = c; }
      }
      const t = best ?? tRaw;
      drag.snapTime = best;
      if (drag.mode === "left") resizeLive(drag.segId, Math.max(0, Math.min(t, drag.origEnd - 0.2)), null);
      else resizeLive(drag.segId, null, Math.max(t, drag.origStart + 0.2));
      el.style.cursor = "ew-resize";
    } else {
      // Move: snap either edge to neighbor edges (+ frozen playhead only when
      // it lies OUTSIDE the dragged span — otherwise the segment sticks to the
      // grab point instead of following the mouse).
      const cands = [...neighborEdges];
      const p = drag.playheadAtGrab;
      if (p <= drag.origStart || p >= drag.origEnd) cands.push(p);
      const durSeg = drag.origEnd - drag.origStart;
      const ns0 = Math.max(0, tRaw - drag.grabDelta);
      let bestNs: number | null = null;
      let snapAt: number | null = null;
      let bd = thr;
      for (const c of cands) {
        const d1 = Math.abs(ns0 - c);
        if (d1 < bd) { bd = d1; bestNs = c; snapAt = c; }
        const d2 = Math.abs(ns0 + durSeg - c);
        if (d2 < bd) { bd = d2; bestNs = c - durSeg; snapAt = c; }
      }
      const ns = Math.max(0, bestNs ?? ns0);
      drag.snapTime = snapAt;
      moveToLive(drag.segId, ns);
      el.style.cursor = "grabbing";
    }
    drawRef.current();
  }, [duration, scrollX, segments, getPps, hitSegment, snapThreshold, beginEdit, resizeLive, moveToLive]);

  const endDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current) {
      dragRef.current = null;
      (e.currentTarget as HTMLDivElement).style.cursor = "";
      drawRef.current();
    }
  }, []);

  const handlePointerLeave = useCallback(() => setHoverX(null), []);

  // --- Custom horizontal scrollbar metrics (track spans container minus padding) ---
  const sbPps = getPps(containerW || 1);
  const sbTotal = Math.max(1, (duration || 0) * sbPps);
  const sbMax = Math.max(0, sbTotal - containerW);
  const sbTrackW = Math.max(1, containerW - 16);
  const sbThumbW = sbMax > 0 ? Math.max(28, (containerW / sbTotal) * sbTrackW) : sbTrackW;
  const sbThumbX = sbMax > 0 ? (Math.min(scrollX, sbMax) / sbMax) * (sbTrackW - sbThumbW) : 0;

  // Zoom controls: 1s window = max zoom, 10m window = min zoom
  const zoomToWindow = (windowSec: number) => {
    const container = containerRef.current;
    if (!container || duration <= 0) return;
    const w = container.clientWidth;
    const base = w / duration;
    const targetPps = w / windowSec;
    const newZoom = targetPps / base;
    setZoom(Math.min(60, Math.max(1, newZoom)));
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted-foreground">Zoom</span>
        <button onClick={() => zoomToWindow(600)} className="rounded border border-border px-1.5 py-0.5 text-xs hover:bg-white/5" title="10m window">10m</button>
        <button onClick={() => zoomToWindow(60)} className="rounded border border-border px-1.5 py-0.5 text-xs hover:bg-white/5">60s</button>
        <button onClick={() => zoomToWindow(10)} className="rounded border border-border px-1.5 py-0.5 text-xs hover:bg-white/5">10s</button>
        <button onClick={() => zoomToWindow(1)} className="rounded border border-border px-1.5 py-0.5 text-xs hover:bg-white/5">1s</button>
        <span className="text-muted-foreground ml-2">{zoom.toFixed(1)}x</span>
        <span className="text-muted-foreground hidden sm:inline">• Ctrl+wheel zoom, drag scroll • {segments.length} segments • {segments.reduce((a, s) => a + s.words.length, 0)} words</span>
      </div>
      <div
        ref={containerRef}
        className="relative w-full overflow-hidden rounded-md border border-white/5 bg-[#0F172A] select-none touch-none"
        style={{ height }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onPointerLeave={handlePointerLeave}
      >
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full cursor-pointer" style={{ height, width: "100%" }} />
        {sbMax > 0 && containerW > 0 && (
          <div
            className="absolute bottom-1 left-2 right-2 h-3.5 rounded-full bg-black/40 hover:bg-black/60 cursor-pointer"
            onPointerDown={(e) => {
              e.stopPropagation();
              if (e.button !== 0) return;
              const track = e.currentTarget as HTMLDivElement;
              const rect = track.getBoundingClientRect();
              const tw = Math.max(1, rect.width);
              const thumbW = Math.max(28, (containerW / sbTotal) * tw);
              const thumbX = (Math.min(scrollX, sbMax) / (sbMax || 1)) * (tw - thumbW);
              const x = e.clientX - rect.left;
              if (x >= thumbX && x <= thumbX + thumbW) {
                sbDragRef.current = { startX: e.clientX, startScroll: scrollX };
              } else {
                const ratio = Math.min(1, Math.max(0, (x - thumbW / 2) / Math.max(1, tw - thumbW)));
                setScrollX(ratio * sbMax);
              }
              try { track.setPointerCapture(e.pointerId); } catch {}
            }}
            onPointerMove={(e) => {
              const d = sbDragRef.current;
              if (!d) return;
              e.stopPropagation();
              const tw = Math.max(1, (e.currentTarget as HTMLDivElement).getBoundingClientRect().width);
              setScrollX(Math.min(sbMax, Math.max(0, d.startScroll + ((e.clientX - d.startX) / tw) * sbTotal)));
            }}
            onPointerUp={() => { sbDragRef.current = null; }}
            onPointerCancel={() => { sbDragRef.current = null; }}
          >
            <div
              className="absolute top-[3px] bottom-[3px] rounded-full bg-white/25 hover:bg-[#EC4899]/80"
              style={{ left: sbThumbX, width: sbThumbW }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
