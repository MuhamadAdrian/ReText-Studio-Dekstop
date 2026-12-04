!macro NSIS_HOOK_POSTINSTALL
  IfSilent retext_ffmpeg_done
  nsExec::ExecToLog 'where.exe ffmpeg.exe'
  Pop $0
  StrCmp $0 0 retext_check_probe retext_ffmpeg_prompt
retext_check_probe:
  nsExec::ExecToLog 'where.exe ffprobe.exe'
  Pop $0
  StrCmp $0 0 retext_ffmpeg_done retext_ffmpeg_prompt
retext_ffmpeg_prompt:
  MessageBox MB_YESNO|MB_ICONQUESTION "Install FFmpeg and FFprobe through Windows Package Manager? These tools are required for local transcription and MP4 export." IDNO retext_ffmpeg_done
  nsExec::ExecToLog 'winget.exe install --id Gyan.FFmpeg --exact --scope user --accept-package-agreements --accept-source-agreements --disable-interactivity'
  Pop $0
  StrCmp $0 0 retext_ffmpeg_done
  MessageBox MB_OK|MB_ICONINFORMATION "FFmpeg setup did not complete. Install Gyan.FFmpeg through WinGet, then restart Re-Text Studio."
retext_ffmpeg_done:
!macroend
