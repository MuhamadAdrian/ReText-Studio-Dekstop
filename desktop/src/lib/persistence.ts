import type { Project } from "@re-text/core";
import { isAndroidApp, saveAndroidDownload } from "./platform";
import { useProjectStore } from "../stores/useProjectStore";

const STORE_KEY = "recent-projects";
const AUTOSAVE_DEBOUNCE = 2000;
let timer: number | null = null;

export async function saveProject(project: Project) {
  const tauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  const json = JSON.stringify(project, null, 2);
  const filename = `${project.title.replace(/[^a-zA-Z0-9-_]/g, "_")}.retext`;
  if (isAndroidApp) {
    await saveAndroidDownload(filename, json);
    return filename;
  }
  if (tauri || "__TAURI_INTERNALS__" in window) {
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const { writeTextFile } = await import("@tauri-apps/plugin-fs");
      const path = await save({ defaultPath: filename, filters: [{ name: "ReText", extensions: ["retext", "json"] }] });
      if (path) {
        await writeTextFile(path, json);
        await addRecent(path, project.title);
      }
      return path;
    } catch {}
  }
  // Fallback: download
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
  return filename;
}

export async function loadProjectFile(path: string): Promise<Project> {
  const tauri = (window as unknown as { __TAURI__?: unknown }).__TAURI__;
  if (tauri || "__TAURI_INTERNALS__" in window) {
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    const txt = await readTextFile(path);
    return JSON.parse(txt) as Project;
  }
  throw new Error("Tauri required for load");
}

async function addRecent(path: string, title: string) {
  try {
    const { LazyStore } = await import("@tauri-apps/plugin-store");
    const store = new LazyStore("retext.json");
    const recents = (await store.get<Array<{ path: string; title: string; date: string }>>(STORE_KEY)) ?? [];
    const next = [{ path, title, date: new Date().toISOString() }, ...recents.filter((r) => r.path !== path)].slice(0, 10);
    await store.set(STORE_KEY, next);
    await store.save();
  } catch {}
}

export function setupAutoSave() {
  const unsub = useProjectStore.subscribe((s) => {
    if (!s.project) return;
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(async () => {
      const proj = useProjectStore.getState().project;
      if (!proj) return;
      try {
        const { LazyStore } = await import("@tauri-apps/plugin-store");
        const store = new LazyStore("retext.json");
        await store.set(`autosave:${proj.id}`, JSON.stringify(proj));
        await store.save();
        console.log("autosaved", proj.id);
      } catch {}
    }, AUTOSAVE_DEBOUNCE);
  });
  return unsub;
}
