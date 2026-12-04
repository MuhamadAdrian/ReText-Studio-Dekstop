import { useEffect, useRef } from "react";
import { useProjectStore } from "../stores/useProjectStore";
import { activeCue, drawCaption } from "../lib/renderCaption";

export default function PreviewCanvas({
  videoRef,
  currentTime,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  currentTime: number;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    handle = useRef<HTMLButtonElement>(null);
  const frame = useRef({
    left: 0,
    top: 0,
    w: 1,
    h: 1,
    id: "",
    x: 0.5,
    y: 0.89,
  });
  const drag = useRef<{
    id: string;
    x: number;
    y: number;
    dx: number;
    dy: number;
    moved: boolean;
    scope: string;
  } | null>(null);
  const clock = useRef(currentTime);
  clock.current = currentTime;
  useEffect(() => {
    const c = canvas.current!,
      button = handle.current!,
      ctx = c.getContext("2d")!;
    let raf = 0;
    function paint() {
      raf = requestAnimationFrame(paint);
      const state = useProjectStore.getState(),
        p = state.project;
      if (!p) return;
      const rect = c.getBoundingClientRect(),
        video = videoRef.current;
      const vr = video?.getBoundingClientRect() ?? rect;
      const scale = Math.min(
        vr.width / (video?.videoWidth || p.videoMeta.width || 1),
        vr.height / (video?.videoHeight || p.videoMeta.height || 1),
      );
      const w = (video?.videoWidth || p.videoMeta.width || 1) * scale,
        h = (video?.videoHeight || p.videoMeta.height || 1) * scale;
      const left = vr.left - rect.left + (vr.width - w) / 2,
        top = vr.top - rect.top + (vr.height - h) / 2;
      const dpr = devicePixelRatio || 1;
      if (
        c.width !== Math.round(rect.width * dpr) ||
        c.height !== Math.round(rect.height * dpr)
      ) {
        c.width = Math.round(rect.width * dpr);
        c.height = Math.round(rect.height * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      const time = video?.currentTime ?? clock.current,
        cue = activeCue(p, time);
      if (!cue || !w || !h) {
        button.hidden = true;
        return;
      }
      const s = { ...p.globalStyle, ...cue.style };
      const pos =
        drag.current?.id === cue.id
          ? drag.current
          : (s.position ?? {
              x: 0.5,
              y: s.alignment === "center" ? 0.5 : 0.89,
            });
      frame.current = { left, top, w, h, id: cue.id, x: pos.x, y: pos.y };
      ctx.translate(left, top);
      const bounds = drawCaption(
        ctx,
        w,
        h,
        p,
        { ...cue, style: { ...s, position: pos } },
        time,
      );
      button.hidden = !bounds;
      if (bounds)
        Object.assign(button.style, {
          left: left + bounds.left + "px",
          top: top + bounds.top + "px",
          width: bounds.width + "px",
          height: bounds.height + "px",
        });
      if (drag.current) {
        ctx.strokeStyle = "#ffffff80";
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(0.05 * w, 0.05 * h, 0.9 * w, 0.9 * h);
        ctx.setLineDash([]);
      }
    }
    paint();
    return () => cancelAnimationFrame(raf);
  }, [videoRef]);
  return (
    <>
      <canvas
        ref={canvas}
        className="absolute inset-0 w-full h-full pointer-events-none"
      />
      <button
        ref={handle}
        hidden
        aria-label="Pilih dan geser posisi subtitle"
        className="absolute pointer-events-auto cursor-move touch-none hover:outline hover:outline-white/60"
        onPointerDown={(e) => {
          const f = frame.current,
            r = canvas.current!.getBoundingClientRect(),
            s = useProjectStore.getState();
          videoRef.current?.pause();
          s.setSelectedSegment(f.id);
          drag.current = {
            id: f.id,
            x: f.x,
            y: f.y,
            dx: e.clientX - r.left - f.left - f.x * f.w,
            dy: e.clientY - r.top - f.top - f.y * f.h,
            moved: false,
            scope: s.styleScope,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const f = frame.current,
            r = canvas.current!.getBoundingClientRect();
          d.moved = true;
          d.x = Math.max(
            0,
            Math.min(1, (e.clientX - r.left - f.left - d.dx) / f.w),
          );
          d.y = Math.max(
            0,
            Math.min(1, (e.clientY - r.top - f.top - d.dy) / f.h),
          );
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (!d?.moved) return;
          const state = useProjectStore.getState(),
            seg = state.project?.segments.find((s) => s.id === d.id),
            position = { x: d.x, y: d.y };
          if (d.scope === "global") state.updateGlobalStyle({ position });
          else if (seg)
            state.updateSegment(seg.id, { style: { ...seg.style, position } });
        }}
      />
    </>
  );
}
