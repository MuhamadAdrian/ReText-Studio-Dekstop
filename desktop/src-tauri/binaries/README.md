# binaries/

> FFmpeg sidecar binaries — LGPL build, per platform.

## Expected files (task 2.1)

- `ffmpeg-x86_64-pc-windows-msvc.exe` — Windows x64 static (7z compressed in release)
- `ffmpeg-x86_64-unknown-linux-gnu` — Linux x64
- `ffmpeg-aarch64-apple-darwin` / `ffmpeg-x86_64-apple-darwin` — macOS

## SHA verify (task 2.1)

Each binary has `.sha256` sidecar:

```bash
sha256sum ffmpeg-x86_64-pc-windows-msvc.exe > ffmpeg-x86_64-pc-windows-msvc.exe.sha256
# Rust side will verify on first run: compare computed vs .sha256
```

## Download (until bundled)

For local dev without bundling, put system `ffmpeg` in PATH and set `models/` via Settings → ffmpeg path auto-detect.

Real FFmpeg LGPL build: `ffmpeg-n6.1.1-win64-lgpl-shared` or `gyan.dev` LGPL build with `--enable-libass` (no --enable-gpl).

## Size

Windows exe ~30MB (7z → ~12MB in installer). Installer total <30MB without models (PRD G5).

