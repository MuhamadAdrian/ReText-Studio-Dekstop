import type { Project } from "@re-text/core";
import { segmentsToSrt } from "@re-text/core";

// SRT export — FR9.1
export function exportSrt(project: Project): string {
  return segmentsToSrt(project.segments);
}

export function downloadText(filename: string, content: string, mime = "text/plain") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

// ASS export — FR9.2 minimal mapping GlobalStyle → [V4+ Styles]
export function exportAss(project: Project): string {
  const s = project.globalStyle;
  const hex = (c: string) => {
    // #RRGGBB → &H00BBGGRR (ASS BGR)
    if (c.startsWith("#") && c.length === 7) {
      const r = c.slice(1, 3), g = c.slice(3, 5), b = c.slice(5, 7);
      return `&H00${b}${g}${r}`;
    }
    return "&H00FFFFFF";
  };
  const header = `[Script Info]
Title: ${project.title}
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${s.fontFamily},${s.fontSize},${hex(s.color)},${hex(s.color)},${hex(s.strokeColor)},${hex(s.bgColor)},${s.fontWeight===700?1:0},0,0,0,100,100,0,0,1,${s.strokeWidth},${s.shadow.blur},${s.alignment==="center"?5:2},10,10,${s.marginBottom??80},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const fmt = (sec: number) => {
    const h = Math.floor(sec/3600), m=Math.floor((sec%3600)/60), s=Math.floor(sec%60), cs=Math.floor((sec*100)%100);
    return `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}.${String(cs).padStart(2,"0")}`;
  };
  const events = project.segments.map((seg) => {
    const text = seg.words.map((w) => {
      if (w.style?.color) {
        const c = w.style.color.startsWith("#") ? `&H00${w.style.color.slice(5,7)}${w.style.color.slice(3,5)}${w.style.color.slice(1,3)}` : "&H00FFFFFF";
        return `{\\c${c}}${w.text}`;
      }
      return w.text;
    }).join(" ");
    return `Dialogue: 0,${fmt(seg.start)},${fmt(seg.end)},Default,,0,0,0,,${text}`;
  }).join("\n");
  return header + events;
}

export { exportVideo } from "./exportVideo";
