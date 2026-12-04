import { create } from "zustand";
import type { Project, Segment, GlobalStyle, VideoMeta, SubtitleMode, WordStyle } from "@re-text/core";
import { PRESET_NORMAL, createProjectId, createWordId } from "@re-text/core";

interface ProjectState {
  styleScope: "global" | "line";
  setStyleScope: (scope: "global" | "line") => void;
  project: Project | null;
  selectedSegmentId: string | null;
  selectedWordId: string | null;
  isTranscribing: boolean;
  createProject: (videoPath: string, meta: VideoMeta, title?: string) => void;
  updateSegment: (id: string, patch: Partial<Segment>) => void;
  updateGlobalStyle: (patch: Partial<GlobalStyle>) => void;
  setMode: (mode: SubtitleMode) => void;
  setSegments: (segments: Segment[]) => void;
  setTranscribing: (v: boolean) => void;
  setSelectedSegment: (id: string | null) => void;
  setSelectedWord: (id: string | null) => void;
  updateSegmentText: (id: string, text: string) => void;
  resizeSegment: (id: string, newStart?: number | null, newEnd?: number | null) => void;
  updateWordStyle: (wordId: string, patch: Partial<WordStyle>) => void;
  clearWordStyle: (wordId: string) => void;
  applyWordStyleToSegment: (wordId: string) => void;
  deleteSegment: (id: string) => void;
  splitAt: (time: number) => void;
  moveSegment: (id: string, deltaSec: number) => void;
  beginEdit: () => void;
  resizeSegmentLive: (id: string, newStart?: number | null, newEnd?: number | null) => void;
  moveSegmentTo: (id: string, newStart: number) => void;
  undo: () => void;
  redo: () => void;
}

const history: Segment[][] = [];
const future: Segment[][] = [];
function pushHistory(segments: Segment[]) {
  history.push(segments);
  if (history.length > 50) history.shift();
  future.length = 0;
}
function clampResize(seg: Segment, ns: number | null | undefined, ne: number | null | undefined, duration: number): Segment {
  const first = seg.words[0], last = seg.words.at(-1);
  const minimum = .01;
  const maxStart = Math.min(seg.end, first?.end ?? seg.end) - minimum;
  const start = Math.max(0, Math.min(ns ?? seg.start, maxStart));
  const minEnd = Math.max(start, last?.start ?? start) + minimum;
  const end = Math.min(duration, Math.max(ne ?? seg.end, minEnd));
  // Only a word crossed by the dragged edge changes. Keep interior timings.
  const words = seg.words.map(w => w.start < start || w.end > end
    ? { ...w, start: Math.max(start, w.start), end: Math.min(end, w.end) }
    : w);
  return { ...seg, start, end, words };
}
function shiftSegment(seg: Segment, delta: number, duration: number): Segment {
  const shift = Math.max(-seg.start, Math.min(delta, duration - seg.end));
  return { ...seg, start: seg.start + shift, end: seg.end + shift,
    words: seg.words.map(w => ({ ...w, start: w.start + shift, end: w.end + shift })) };
}
export const useProjectStore = create<ProjectState>((set, get) => ({
  styleScope: "global",
  setStyleScope: styleScope => set({styleScope}),
  project: null,
  selectedSegmentId: null,
  selectedWordId: null,
  isTranscribing: false,
  createProject: (videoPath, meta, title) => {
    history.length = future.length = 0;
    set({ selectedSegmentId: null, selectedWordId: null,
      project: {
        id: createProjectId(),
        title: title || videoPath.split(/[\\/]/).pop() || "Untitled",
        videoPath,
        videoMeta: meta,
        segments: [],
        globalStyle: PRESET_NORMAL,
        mode: "normal",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        appVersion: "0.1.0",
      },
    });
  },
  setSegments: (segments) =>
    set((s) => {
      if (!s.project) return s;
      pushHistory(s.project.segments);
      return { project: { ...s.project, segments, updatedAt: new Date().toISOString() } };
    }),
  setTranscribing: (v) => set({ isTranscribing: v }),
  setSelectedSegment: (id) => set({ selectedSegmentId: id, selectedWordId: null }),
  setSelectedWord: (id) => set({ selectedWordId: id }),
  // Edit caption text: re-split words, redistribute timings proportionally by
  // char weight across the segment span. Styles/confidence carried by index.
  updateSegmentText: (id, text) =>
    set((s) => {
      if (!s.project) return s;
      const seg = s.project.segments.find((x) => x.id === id);
      if (!seg) return s;
      const parts = text.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return s;
      pushHistory(s.project.segments);
      const totalChars = parts.reduce((a, w) => a + Math.max(1, w.length), 0);
      const span = Math.max(0.2, seg.end - seg.start);
      let t = seg.start;
      const words = parts.map((txt, i) => {
        const old = seg.words[i];
        const dur = Math.max(0.08, (span * Math.max(1, txt.length)) / totalChars);
        const w = {
          id: old?.id ?? createWordId(),
          text: txt,
          start: t,
          end: Math.min(seg.end, t + dur),
          confidence: old?.confidence ?? 0.95,
          ...(old?.style ? { style: old.style } : {}),
        };
        t += dur;
        return w;
      });
      if (words.length > 0) words[words.length - 1].end = seg.end;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((x) => (x.id === id ? { ...x, words } : x)),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  // Trim only words touched by the edited edge.
  resizeSegment: (id, newStart, newEnd) =>
    set((s) => {
      if (!s.project) return s;
      const seg = s.project.segments.find((x) => x.id === id);
      if (!seg) return s;
      const next = clampResize(seg, newStart, newEnd, s.project.videoMeta.duration);
      if (next.start === seg.start && next.end === seg.end) return s;
      pushHistory(s.project.segments);
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((x) => (x.id === id ? next : x)),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  // Per-word style tweaks (no history push — avoids flooding undo on slider drags).
  updateWordStyle: (wordId, patch) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((seg) => ({
            ...seg,
            words: seg.words.map((w) => (w.id === wordId ? { ...w, style: { ...w.style, ...patch } } : w)),
          })),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  clearWordStyle: (wordId) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((seg) => ({
            ...seg,
            words: seg.words.map((w) => {
              if (w.id !== wordId) return w;
              const { style: _omit, ...rest } = w;
              return rest;
            }),
          })),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  // Copy selected word's style override to every word in its segment.
  applyWordStyleToSegment: (wordId) =>
    set((s) => {
      if (!s.project) return s;
      const seg = s.project.segments.find((x) => x.words.some((w) => w.id === wordId));
      const src = seg?.words.find((w) => w.id === wordId);
      if (!seg || !src?.style) return s;
      const style = { ...src.style };
      pushHistory(s.project.segments);
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((x) =>
            x.id === seg.id ? { ...x, words: x.words.map((w) => ({ ...w, style: { ...style } })) } : x
          ),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  deleteSegment: (id) =>
    set((s) => {
      if (!s.project) return s;
      pushHistory(s.project.segments);
      return {
        project: { ...s.project, segments: s.project.segments.filter((x) => x.id !== id), updatedAt: new Date().toISOString() },
        selectedSegmentId: s.selectedSegmentId === id ? null : s.selectedSegmentId,
        selectedWordId: null,
      };
    }),
  splitAt: (time) =>
    set((s) => {
      if (!s.project) return s;
      const idx = s.project.segments.findIndex((seg) => seg.start <= time && time < seg.end);
      if (idx === -1) return s;
      const seg = s.project.segments[idx];
      // Find word index where split
      const wordIdx = seg.words.findIndex((w) => w.start <= time && time < w.end);
      const splitIdx = wordIdx === -1 ? seg.words.findIndex((w) => w.start > time) : wordIdx;
      if (splitIdx <= 0 || splitIdx >= seg.words.length) return s;
      pushHistory(s.project.segments);
      const leftWords = seg.words.slice(0, splitIdx);
      const rightWords = seg.words.slice(splitIdx);
      const left: Segment = { ...seg, id: seg.id + "_a", words: leftWords, start: leftWords[0].start, end: leftWords[leftWords.length - 1].end };
      const right: Segment = { ...seg, id: seg.id + "_b", words: rightWords, start: rightWords[0].start, end: rightWords[rightWords.length - 1].end, speaker: seg.speaker };
      const next = [...s.project.segments];
      next.splice(idx, 1, left, right);
      return { project: { ...s.project, segments: next, updatedAt: new Date().toISOString() } };
    }),
  moveSegment: (id, deltaSec) =>
    set((s) => {
      if (!s.project) return s;
      pushHistory(s.project.segments);
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((seg) => (seg.id === id ? shiftSegment(seg, deltaSec, s.project!.videoMeta.duration) : seg)),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  // Snapshot once at drag start so the whole drag = single undo entry.
  beginEdit: () =>
    set((s) => {
      if (!s.project) return s;
      pushHistory(s.project.segments);
      return {};
    }),
  // Live drag updates (no history, no rounding) — call beginEdit() first.
  resizeSegmentLive: (id, newStart, newEnd) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((x) => (x.id === id ? clampResize(history.at(-1)?.find(original => original.id === id) ?? x, newStart, newEnd, s.project!.videoMeta.duration) : x)),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  // Absolute live move (idempotent: same newStart twice = no-op). The old
  // relative-delta version re-applied the full grab offset on every mousemove,
  // making the segment run away from the cursor.
  moveSegmentTo: (id, newStart) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((seg) => {
            if (seg.id !== id) return seg;
            const ns = Math.max(0, newStart);
            if (ns === seg.start) return seg;
            return shiftSegment(seg, ns - seg.start, s.project!.videoMeta.duration);
          }),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  undo: () =>
    set((s) => {
      if (!history.length || !s.project) return s;
      future.push(s.project.segments);
      const prev = history.pop()!;
      return { project: { ...s.project, segments: JSON.parse(JSON.stringify(prev)), updatedAt: new Date().toISOString() } };
    }),
  redo: () =>
    set((s) => {
      if (!future.length || !s.project) return s;
      history.push(s.project.segments);
      const next = future.pop()!;
      return { project: { ...s.project, segments: JSON.parse(JSON.stringify(next)), updatedAt: new Date().toISOString() } };
    }),
  updateSegment: (id, patch) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          segments: s.project.segments.map((seg) => (seg.id === id ? { ...seg, ...patch } : seg)),
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  updateGlobalStyle: (patch) =>
    set((s) => {
      if (!s.project) return s;
      return {
        project: {
          ...s.project,
          globalStyle: { ...s.project.globalStyle, ...patch },
          updatedAt: new Date().toISOString(),
        },
      };
    }),
  setMode: (mode) =>
    set((s) => {
      if (!s.project) return s;
      return { project: { ...s.project, mode } };
    }),
}));
