# apps/

> **Status:** Placeholder untuk submodule public — **jangan `git init` dulu** (nanti aja).

## Rencana Repo Split

- **Root `re-text/`** → **private master repo** (docs, openspec, design-system, packages/core, config). Berisi PRD, DESIGN, OpenSpec, dan shared core.
- **`apps/`** → **public repo (submodule)** untuk sementara — berisi aplikasi desktop/mobile yang bisa di-open source. Nanti akan di-`git submodule add <public-url> apps`.

```
re-text/ (private master)
├─ docs/mvp1-auto-subtitle-studio/   # PRD + DESIGN — private
├─ openspec/                         # specs, changes — private
├─ design-system/                    # MASTER.md — private
├─ packages/core/                    # shared Word/Segment/Project schema — private (akan di-share ke public via publish)
└─ apps/                             # ← submodule public (belum di-init)
   └─ desktop/                       # Tauri v2 + Vite + React + TS (akan public)
```

## Kenapa `apps/` Submodule?

1.  **Master private** tetap pegang PRD, roadmap SaaS, dan core IP.
2.  **Apps public** memudahkan community/contributor build tanpa akses private, dan CI public bisa build installer tanpa expose secrets.

## Instruksi Nanti (JANGAN jalankan sekarang)

```bash
# 1. Buat repo public kosong di GitHub: github.com/<org>/re-text-apps
# 2. Dari root re-text (private):
git submodule add https://github.com/<org>/re-text-apps.git apps
git commit -m "chore: add apps as public submodule"
# 3. Isi apps/desktop via tasks di openspec/changes/retext-mvp1-foundation/tasks.md
```

## Saat Ini (Placeholder)

- `apps/desktop/src/` — akan isi React + Tailwind + Pixi + Zustand
- `apps/desktop/src-tauri/` — akan isi Rust whisper.rs + ffmpeg.rs
- Tanpa `.git` di dalam `apps/` sampai step di atas dijalankan — biarkan sebagai folder biasa.

## Catatan

- `.gitignore` root sudah exclude `apps/` dari tracking private? **Tidak** — `apps/` tetap di-track sebagai folder kosong via `.gitkeep` sampai jadi submodule (saat itu git akan track `gitlink` bukan file).
- `packages/core` tetap di private; untuk share ke public bisa `npm publish` atau `git subtree` — tidak via submodule.

