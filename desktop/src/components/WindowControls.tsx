import { useEffect, useState } from "react";

export default function WindowControls() {
  const [isTauri, setIsTauri] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const check = () => {
      const hasTauri = !!(window as unknown as { __TAURI__?: unknown }).__TAURI__ || !!(window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
      setIsTauri(hasTauri);
    };
    check();
    let unlistenResized: (() => void) | undefined;
    let cancelled = false;
    // Check initial maximized state if Tauri
    (async () => {
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const win = getCurrentWindow();
        if (!cancelled) setIsMaximized(await win.isMaximized());
        // Listen for resize to update maximize icon — also listen to isMaximized via polling as fallback
        try {
          const off = await win.onResized(async () => {
            try { if (!cancelled) setIsMaximized(await win.isMaximized()); } catch {}
          });
          unlistenResized = off;
        } catch {}
        // Also listen to window state change via interval fallback (some Tauri versions don't fire onResized for maximize)
        const interval = window.setInterval(async () => {
          try { if (!cancelled) setIsMaximized(await win.isMaximized()); } catch {}
        }, 800);
        (unlistenResized as unknown as { _interval?: number })._interval = interval as unknown as number;
      } catch {}
    })();
    // Also poll for Tauri flag a bit (webview init race)
    const t = setTimeout(check, 800);
    return () => {
      cancelled = true;
      clearTimeout(t);
      try { unlistenResized?.(); } catch {}
      const iv = (unlistenResized as unknown as { _interval?: number })?._interval;
      if (iv) clearInterval(iv);
    };
  }, []);

  const minimize = async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      // If maximized, some WM need unmaximize before minimize — try direct first, fallback to unmaximize+minimize
      try { await win.minimize(); } catch {
        try { if (await win.isMaximized()) await win.unmaximize(); await win.minimize(); } catch {}
      }
      console.log("[WindowControls] minimize clicked, isMaximized was", isMaximized);
    } catch (e) { console.warn("[WindowControls] minimize failed", e); }
  };
  const toggleMaximize = async () => {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      const maximized = await win.isMaximized();
      console.log("[WindowControls] toggleMaximize before", maximized);
      if (maximized) await win.unmaximize();
      else await win.maximize();
      // Re-check after a tick
      setTimeout(async () => {
        try { setIsMaximized(await win.isMaximized()); } catch {}
      }, 120);
    } catch (e) { console.warn("[WindowControls] toggleMaximize failed", e); }
  };
  const close = async () => {
    try { const { getCurrentWindow } = await import("@tauri-apps/api/window"); await getCurrentWindow().close(); } catch { window.close(); }
  };

  // In browser dev (pnpm dev without Tauri) still show disabled preview so user knows where controls are
  if (!isTauri) {
    return (
      <div className="flex items-center gap-0 ml-2 opacity-60" title="Window controls — aktif saat dijalankan via Tauri (pnpm tauri:dev)">
        <button disabled className="h-8 w-8 flex items-center justify-center rounded cursor-not-allowed" title="Minimize (Tauri only)">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="1" y="4.5" width="8" height="1" fill="currentColor" /></svg>
        </button>
        <button disabled className="h-8 w-8 flex items-center justify-center rounded cursor-not-allowed" title="Maximize (Tauri only)">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1" fill="none" /></svg>
        </button>
        <button disabled className="h-8 w-8 flex items-center justify-center rounded cursor-not-allowed" title="Close (Tauri only)">
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" strokeWidth="1.2" /></svg>
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-0 ml-2" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <button onClick={minimize} className="h-8 w-8 flex items-center justify-center hover:bg-white/10 rounded transition-colors" title="Minimize" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="1" y="4.5" width="8" height="1" fill="currentColor" /></svg>
      </button>
      <button onClick={toggleMaximize} className="h-8 w-8 flex items-center justify-center hover:bg-white/10 rounded transition-colors" title={isMaximized ? "Restore" : "Maximize"} style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        {isMaximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="2.5" y="1" width="6" height="6" stroke="currentColor" strokeWidth="1" fill="none"/><rect x="1" y="2.5" width="6" height="6" fill="#0F172A" stroke="currentColor" strokeWidth="1"/></svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><rect x="1.5" y="1.5" width="7" height="7" stroke="currentColor" strokeWidth="1" fill="none" /></svg>
        )}
      </button>
      <button onClick={close} className="h-8 w-8 flex items-center justify-center hover:bg-[#DC2626] hover:text-white rounded transition-colors" title="Close" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
    </div>
  );
}
