import { useEffect, useRef, useState } from "react";
import { useProjectStore } from "../stores/useProjectStore";
import { getEffectiveWordStyle } from "@re-text/core";
import type { Segment } from "@re-text/core";

interface Props {
  currentTime: number;
  onSeek: (t: number) => void;
}

const ANIMATIONS = ["none", "pop", "bounce", "fade", "karaoke"] as const;

export default function CaptionEditor({ currentTime, onSeek }: Props) {
  const project = useProjectStore((s) => s.project);
  const selectedSegmentId = useProjectStore((s) => s.selectedSegmentId);
  const selectedWordId = useProjectStore((s) => s.selectedWordId);
  const undo = useProjectStore((s) => s.undo);
  const redo = useProjectStore((s) => s.redo);
  const setSelectedWord = useProjectStore((s) => s.setSelectedWord);
  const updateWordStyle = useProjectStore((s) => s.updateWordStyle);
  const clearWordStyle = useProjectStore((s) => s.clearWordStyle);
  const applyWordStyleToSegment = useProjectStore((s) => s.applyWordStyleToSegment);

  const replayFrame=useRef(0);
  const [edge,setEdge]=useState<"start"|"end"|"move">("move");
  useEffect(()=>()=>cancelAnimationFrame(replayFrame.current),[project?.id,selectedSegmentId]);
  if (!project) return null;
  const selected=project.segments.find(s=>s.id===selectedSegmentId);
  function replay(seg:Segment){
    const video=document.querySelector("video");if(!video)return;
    cancelAnimationFrame(replayFrame.current);
    onSeek(Math.max(0,seg.start-.5));
    const stop=Math.min(video.duration,seg.end+.5);
    const tick=()=>{if(video.currentTime>=stop){video.pause();return;}if(!video.paused)replayFrame.current=requestAnimationFrame(tick);};
    video.play().then(()=>{replayFrame.current=requestAnimationFrame(tick);}).catch(()=>{});
  }

  const selectedWord = project.segments.flatMap((s) => s.words).find((w) => w.id === selectedWordId) ?? null;
  const selectedWordSeg = project.segments.find((s) => s.words.some((w) => w.id === selectedWordId)) ?? null;
  const eff = selectedWord ? getEffectiveWordStyle(selectedWord, {...project.globalStyle, ...selectedWordSeg?.style}) : null;
  const wordCount = project.segments.reduce((a, s) => a + s.words.length, 0);

  return (
    <div className="w-full h-full flex flex-col rounded-xl border border-border bg-card overflow-hidden min-h-0">
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-white/[0.03]">
        <span className="text-xs font-semibold">Captions</span>
        <span className="text-[11px] font-mono text-muted-foreground">{project.segments.length} seg • {wordCount} words</span>
        <span className="text-[11px] font-mono text-muted-foreground hidden sm:inline">• ▶ {currentTime.toFixed(2)}s</span>
        <div className="ml-auto flex items-center gap-1">
          <button onClick={undo} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-white/5" title="Undo (Ctrl+Z)">↩</button>
          <button onClick={redo} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-white/5" title="Redo (Ctrl+Y)">↪</button>
        </div>
      </div>

      {selected && <div className="flex flex-wrap items-center gap-1 px-3 py-2 border-b border-border text-xs">
        <select aria-label="Bagian timing" className="bg-card" value={edge} onChange={e=>setEdge(e.target.value as typeof edge)}><option value="move">Seluruh baris</option><option value="start">Awal</option><option value="end">Akhir</option></select>
        {[-.05,.05].map(delta=><button className="rounded border border-border px-2" key={delta} onClick={()=>{const st=useProjectStore.getState();if(edge==="move")st.moveSegment(selected.id,delta);else st.resizeSegment(selected.id,edge==="start"?selected.start+delta:null,edge==="end"?selected.end+delta:null);}}>{delta<0?"−":"+"}50 ms</button>)}
        <button className="rounded border border-border px-2" onClick={()=>replay(selected)}>Putar cuplikan</button>
      </div>}
      {selectedWord && selectedWordSeg && eff && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[#EC4899]/30 bg-[#EC4899]/5">
          <span className="text-[11px] font-semibold">“{selectedWord.text}”</span>
          <span className="text-[10px] font-mono text-muted-foreground">[{selectedWord.start.toFixed(2)}–{selectedWord.end.toFixed(2)}]</span>
          <label className="flex items-center gap-1 text-[11px]" title="Warna kata">
            <input
              type="color"
              value={eff.color}
              onChange={(e) => updateWordStyle(selectedWord.id, { color: e.target.value })}
              className="h-6 w-8 cursor-pointer rounded border border-border bg-transparent"
            />
          </label>
          <select
            value={eff.animation}
            onChange={(e) => updateWordStyle(selectedWord.id, { animation: e.target.value as typeof eff.animation })}
            className="rounded bg-[#0F172A] border border-border px-1.5 py-1 text-[11px]"
            title="Animasi kata (mode TikTok)"
          >
            {ANIMATIONS.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <div className="flex items-center gap-1" title="Ukuran font kata">
            <button onClick={() => updateWordStyle(selectedWord.id, { fontSize: Math.max(24, eff.fontSize - 4) })} className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-white/5">A−</button>
            <span className="text-[10px] font-mono text-muted-foreground w-8 text-center">{eff.fontSize}</span>
            <button onClick={() => updateWordStyle(selectedWord.id, { fontSize: Math.min(144, eff.fontSize + 4) })} className="rounded border border-border px-1.5 py-0.5 text-[11px] hover:bg-white/5">A+</button>
          </div>
          <button onClick={() => applyWordStyleToSegment(selectedWord.id)} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-white/5" title="Terapkan style kata ini ke semua kata dalam segmentnya">⤢ Segmen</button>
          <button onClick={() => clearWordStyle(selectedWord.id)} className="rounded border border-border px-2 py-1 text-[11px] hover:bg-white/5" title="Hapus override kata (kembali ke global)">Reset</button>
          <button onClick={() => setSelectedWord(null)} className="ml-auto text-[11px] px-1.5 py-1 text-muted-foreground hover:text-white" title="Tutup">✕</button>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-auto divide-y divide-border/50">
        {project.segments.length === 0 && (
          <p className="px-3 py-4 text-xs text-muted-foreground text-center">Belum ada caption — klik Generate Subtitle.</p>
        )}
        {project.segments.map((seg, i) => (
          <CaptionRow key={seg.id} seg={seg} index={i} currentTime={currentTime} onSeek={onSeek} selected={seg.id === selectedSegmentId} />
        ))}
      </div>
      <div className="px-3 py-1.5 border-t border-border text-[10px] text-muted-foreground">
        Klik baris untuk seek • klik kata untuk styling per-kata • Enter/blur untuk simpan • S split • Del hapus • Ctrl+Z undo
      </div>
    </div>
  );
}

function CaptionRow({ seg, index, currentTime, onSeek, selected }: { seg: Segment; index: number; currentTime: number; onSeek: (t: number) => void; selected: boolean }) {
  const setSelectedSegment = useProjectStore((s) => s.setSelectedSegment);
  const setSelectedWord = useProjectStore((s) => s.setSelectedWord);
  const selectedWordId = useProjectStore((s) => s.selectedWordId);
  const updateSegmentText = useProjectStore((s) => s.updateSegmentText);
  const resizeSegment = useProjectStore((s) => s.resizeSegment);
  const moveSegment = useProjectStore((s) => s.moveSegment);
  const deleteSegment = useProjectStore((s) => s.deleteSegment);

  const segText = seg.words.map((w) => w.text).join(" ");
  const [textDraft, setTextDraft] = useState<string | null>(null);
  const [startDraft, setStartDraft] = useState<string | null>(null);
  const [endDraft, setEndDraft] = useState<string | null>(null);

  const isActive = currentTime >= seg.start && currentTime <= seg.end;

  const commitText = () => {
    if (textDraft !== null) {
      const v = textDraft;
      setTextDraft(null);
      if (v.trim() && v.trim() !== segText) updateSegmentText(seg.id, v);
    }
  };
  const commitStart = () => {
    if (startDraft !== null) {
      const v = parseFloat(startDraft);
      setStartDraft(null);
      if (Number.isFinite(v)) resizeSegment(seg.id, v, null);
    }
  };
  const commitEnd = () => {
    if (endDraft !== null) {
      const v = parseFloat(endDraft);
      setEndDraft(null);
      if (Number.isFinite(v)) resizeSegment(seg.id, null, v);
    }
  };
  const onKeyCommit = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") (e.target as HTMLInputElement).blur(); // blur commits
    else if (e.key === "Escape") { setTextDraft(null); setStartDraft(null); setEndDraft(null); }
  };

  return (
    <div
      onClick={() => { setSelectedSegment(seg.id); onSeek(seg.start); }}
      className={`px-3 py-2 space-y-1.5 cursor-pointer ${selected ? "bg-[#EC4899]/10" : isActive ? "bg-white/[0.04]" : "hover:bg-white/[0.02]"}`}
    >
      <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <span className={`text-[10px] font-mono w-7 h-5 rounded flex items-center justify-center ${isActive ? "bg-[#EC4899] text-white" : "bg-white/10 text-muted-foreground"}`}>{index + 1}</span>
        <input
          type="number" step={0.05} min={0}
          value={startDraft ?? seg.start.toFixed(2)}
          onChange={(e) => setStartDraft(e.target.value)}
          onBlur={commitStart}
          onKeyDown={onKeyCommit}
          onClick={(e) => e.stopPropagation()}
          className="w-[70px] rounded bg-[#0F172A] border border-border px-1.5 py-1 text-[11px] font-mono"
          title="Start (detik) — Enter untuk simpan"
        />
        <span className="text-muted-foreground text-[11px]">→</span>
        <input
          type="number" step={0.05} min={0}
          value={endDraft ?? seg.end.toFixed(2)}
          onChange={(e) => setEndDraft(e.target.value)}
          onBlur={commitEnd}
          onKeyDown={onKeyCommit}
          onClick={(e) => e.stopPropagation()}
          className="w-[70px] rounded bg-[#0F172A] border border-border px-1.5 py-1 text-[11px] font-mono"
          title="End (detik) — Enter untuk simpan"
        />
        <span className="text-[10px] font-mono text-muted-foreground">{(seg.end - seg.start).toFixed(1)}s</span>
        <div className="ml-auto flex flex-wrap items-center gap-1" onClick={e=>e.stopPropagation()}>
          <button onClick={() => resizeSegment(seg.id, currentTime, null)} className="rounded border border-border px-1.5 py-1 text-[10px] hover:bg-white/5" title={`Set start = playhead (${currentTime.toFixed(2)}s)`}>⌖S</button>
          <button onClick={() => resizeSegment(seg.id, null, currentTime)} className="rounded border border-border px-1.5 py-1 text-[10px] hover:bg-white/5" title={`Set end = playhead (${currentTime.toFixed(2)}s)`}>⌖E</button>
          <button onClick={() => moveSegment(seg.id, -0.5)} className="rounded border border-border px-1.5 py-1 text-[10px] font-mono hover:bg-white/5" title="Geser −0.5s">−.5</button>
          <button onClick={() => moveSegment(seg.id, -0.05)} className="rounded border border-border px-1.5 py-1 text-[10px] font-mono hover:bg-white/5" title="Geser −0.05s">−50 ms</button>
          <button onClick={() => moveSegment(seg.id, 0.05)} className="rounded border border-border px-1.5 py-1 text-[10px] font-mono hover:bg-white/5" title="Geser +0.05s">+50 ms</button>
          <button onClick={() => moveSegment(seg.id, 0.5)} className="rounded border border-border px-1.5 py-1 text-[10px] font-mono hover:bg-white/5" title="Geser +0.5s">+.5</button>
          <button onClick={() => deleteSegment(seg.id)} className="rounded border border-[#DC2626]/30 text-[#FCA5A5] px-1.5 py-1 text-[10px] hover:bg-[#DC2626]/20" title="Hapus segment (undo: Ctrl+Z)">🗑</button>
        </div>
      </div>
      <input
        value={textDraft ?? segText}
        onChange={(e) => setTextDraft(e.target.value)}
        onBlur={commitText}
        onKeyDown={onKeyCommit}
        onClick={(e) => e.stopPropagation()}
        className="w-full rounded bg-[#0F172A] border border-border px-2 py-1.5 text-xs"
        title="Edit teks — Enter/klik luar untuk simpan"
        placeholder="(kosong)"
      />
      <div className="flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
        {seg.words.map((w) => (
          <button
            key={w.id}
            onClick={() => { setSelectedSegment(seg.id); setSelectedWord(w.id); onSeek(w.start); }}
            className={`rounded px-1.5 py-0.5 text-[11px] border transition-colors ${w.id === selectedWordId ? "bg-[#EC4899] text-white border-[#EC4899]" : w.confidence < 0.6 ? "bg-amber-500/15 text-amber-200 border-amber-500/30 hover:bg-amber-500/25" : "bg-white/5 border-border hover:bg-white/10"}`}
            title={`${w.start.toFixed(2)}–${w.end.toFixed(2)}s • conf ${(w.confidence * 100).toFixed(0)}% • klik untuk styling`}
          >
            {w.text}
          </button>
        ))}
      </div>
    </div>
  );
}
