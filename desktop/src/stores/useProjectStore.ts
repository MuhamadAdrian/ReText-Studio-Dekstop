import { create } from "zustand";
import type { Project, Segment, GlobalStyle, VideoMeta, SubtitleMode } from "@re-text/core";
import { PRESET_NORMAL, createProjectId } from "@re-text/core";

interface ProjectState {
  project: Project | null;
  selectedSegmentId: string | null;
  selectedWordId: string | null;
  isTranscribing: boolean;
  createProject: (videoPath: string, meta: VideoMeta) => void;
  updateSegment: (id: string, patch: Partial<Segment>) => void;
  updateGlobalStyle: (patch: Partial<GlobalStyle>) => void;
  setMode: (mode: SubtitleMode) => void;
}

export const useProjectStore = create<ProjectState>((set) => ({
  project: null,
  selectedSegmentId: null,
  selectedWordId: null,
  isTranscribing: false,
  createProject: (videoPath, meta) =>
    set({
      project: {
        id: createProjectId(),
        title: videoPath.split("/").pop() || "Untitled",
        videoPath,
        videoMeta: meta,
        segments: [],
        globalStyle: PRESET_NORMAL,
        mode: "normal",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        appVersion: "0.1.0",
      },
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
