export default function App() {
  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* TopBar glass 48px */}
      <header
        data-tauri-drag-region
        className="topbar h-[48px] flex items-center justify-between px-4 border-b border-border"
      >
        <div className="flex items-center gap-3">
          <span className="font-bold tracking-tight">re-text</span>
          <span className="text-xs text-muted-foreground">Studio</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/20 px-2.5 py-1 text-xs font-semibold">
            <span className="h-2 w-2 rounded-full bg-[#10B981] animate-pulse" /> 100% Offline • No Upload
          </span>
        </div>
      </header>

      <main className="flex-1 flex">
        {/* Left */}
        <aside className="w-[260px] bg-card border-r border-border p-4 hidden lg:block">
          <p className="text-sm text-muted-foreground">Media bin placeholder</p>
        </aside>

        {/* Center */}
        <section className="flex-1 flex flex-col items-center justify-center p-8 gap-4">
          <div className="aspect-video w-full max-w-[720px] bg-black rounded-lg shadow-lg flex items-center justify-center border border-border">
            <p className="text-muted-foreground text-sm">Preview Canvas — Pixi overlay placeholder</p>
          </div>
          <p className="text-xs font-mono text-muted-foreground">Drop MP4 to start — see PRD FR1</p>
        </section>

        {/* Right */}
        <aside className="w-[320px] bg-card border-l border-border p-4 hidden xl:block">
          <p className="text-sm text-muted-foreground">Style Panel placeholder</p>
        </aside>
      </main>

      {/* Timeline */}
      <footer className="h-[280px] bg-[var(--color-bg-600)] border-t border-border p-4">
        <p className="text-xs font-mono text-muted-foreground">Timeline 1 track — Canvas placeholder (PRD FR4)</p>
        <div className="mt-4 h-[60px] bg-[#334155]/40 rounded-md flex items-center justify-center">
          <span className="text-xs text-muted-foreground">Waveform 60px</span>
        </div>
      </footer>
    </div>
  );
}
