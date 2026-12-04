import {
  getEffectiveWordStyle,
  type Project,
  type Segment,
} from "@re-text/core";

export function activeCue(project: Project, time: number) {
  let cue: Segment | undefined;
  for (const s of project.segments) {
    if (s.start <= time && time < s.end && (!cue || s.start >= cue.start))
      cue = s;
  }
  return cue;
}

// Coordinates and font metrics are shared by preview and the MP4 overlay.
export function drawCaption(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: Project,
  cue: Segment,
  time: number,
) {
  const style = { ...project.globalStyle, ...cue.style };
  const unit = Math.min(width, height) / 1080;
  const W = width / unit,
    H = height / unit;
  const pos = style.position ?? {
    x: 0.5,
    y: style.alignment === "center" ? 0.5 : 0.89,
  };
  const activeWord = cue.words.reduce<(typeof cue.words)[number] | undefined>((current, word) => {
    if (word.start <= time && time < word.end && (!current || word.start >= current.start)) return word;
    return current;
  }, undefined);
  const karaokeEnds = new Map(cue.words.map((word, index) => [
    word,
    Math.min(word.end, cue.words[index + 1]?.start ?? cue.end),
  ]));
  const words =
    project.mode === "tiktok"
      ? (activeWord ? [activeWord] : [])
      : cue.words;
  if (!words.length) return;
  ctx.save();
  ctx.scale(unit, unit);
  const limit = (W * (style.widthPercent ?? 90)) / 100;
  const tokens = words.map((word) => {
    const s = getEffectiveWordStyle(word, style);
    const font =
      s.fontWeight +
      " " +
      s.fontSize +
      "px " +
      JSON.stringify(s.fontFamily) +
      ", sans-serif";
    const text = style.uppercase ? word.text.toUpperCase() : word.text;
    ctx.font = font;
    ctx.letterSpacing = (style.spacing ?? 0) + "px";
    return {
      word,
      s,
      font,
      text,
      w: ctx.measureText(text).width,
      space: ctx.measureText(" ").width,
    };
  });
  const lines: { tokens: typeof tokens; width: number; height: number }[] = [];
  for (const token of tokens) {
    let line = lines.at(-1);
    if (!line || line.width + token.space + token.w > limit) {
      line = { tokens: [], width: 0, height: 0 };
      lines.push(line);
    }
    line.width += token.w + (line.tokens.length ? token.space : 0);
    line.height = Math.max(line.height, token.s.fontSize * style.lineHeight);
    line.tokens.push(token);
  }
  const boxW = Math.max(...lines.map((l) => l.width)),
    boxH = lines.reduce((sum, l) => sum + l.height, 0);
  const fit = Math.min(1, limit / Math.max(1, boxW), H / Math.max(1, boxH));
  const pad = style.bgPadding;
  const cx = Math.max(
    (boxW * fit) / 2,
    Math.min(W - (boxW * fit) / 2, pos.x * W),
  );
  const cy = Math.max(
    (boxH * fit) / 2,
    Math.min(H - (boxH * fit) / 2, pos.y * H),
  );
  const seconds = Math.max(0.001, (style.effectMs ?? 220) / 1000);
  const enter = Math.min(
    1,
    (time - cue.start) / Math.min(seconds, (cue.end - cue.start) / 2),
  );
  const intensity = (style.intensity ?? 100) / 100;
  ctx.translate(
    cx,
    cy + (style.entrance === "slide" ? (1 - enter) * 36 * intensity : 0),
  );
  ctx.scale(fit, fit);
  if (style.entrance === "fade") ctx.globalAlpha = enter;
  if (style.bgColor !== "transparent") {
    ctx.save();
    ctx.globalAlpha *= style.bgOpacity ?? 1;
    ctx.fillStyle = style.bgColor;
    ctx.beginPath();
    ctx.roundRect(
      -boxW / 2 - pad,
      -boxH / 2 - pad,
      boxW + 2 * pad,
      boxH + 2 * pad,
      style.bgRadius,
    );
    ctx.fill();
    ctx.restore();
  }
  let y = -boxH / 2;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const line of lines) {
    let x =
      style.textAlign === "left"
        ? -boxW / 2
        : style.textAlign === "right"
          ? boxW / 2 - line.width
          : -line.width / 2;
    for (const [i, t] of line.tokens.entries()) {
      if (i) x += t.space;
      const active = t.word === activeWord;
      ctx.save();
      ctx.translate(x + t.w / 2, y + line.height / 2);
      const progress = Math.min(
        1,
        Math.max(
          0,
          (time - t.word.start) /
            Math.min(seconds, Math.max(0.001, t.word.end - t.word.start)),
        ),
      );
      if (active && t.s.animation === "pop") {
        const scale = 1 + 0.18 * Math.sin(progress * Math.PI) * intensity;
        ctx.scale(scale, scale);
      }
      if (active && t.s.animation === "bounce")
        ctx.translate(0, -12 * Math.sin(progress * Math.PI) * intensity);
      if (active && t.s.animation === "fade") ctx.globalAlpha *= progress;
      ctx.font = t.font;
      ctx.lineJoin = "round";
      ctx.shadowColor = t.s.shadow.color;
      ctx.shadowBlur = t.s.shadow.blur * unit;
      ctx.shadowOffsetX = t.s.shadow.x * unit;
      ctx.shadowOffsetY = t.s.shadow.y * unit;
      if (t.s.strokeWidth) {
        ctx.lineWidth = t.s.strokeWidth * 2;
        ctx.strokeStyle = t.s.strokeColor;
        ctx.strokeText(t.text, 0, 0);
      }
      ctx.fillStyle = t.s.color;
      ctx.fillText(t.text, 0, 0);
      if (t.s.animation === "karaoke" && time >= t.word.start) {
        const end = karaokeEnds.get(t.word) ?? t.word.end;
        const sweep = Math.min(1, (time - t.word.start) / Math.max(0.001, end - t.word.start));
        ctx.beginPath();
        ctx.rect(-t.w / 2, -line.height, t.w * sweep, line.height * 2);
        ctx.clip();
        ctx.fillStyle = style.activeColor ?? "#ffcf54";
        ctx.fillText(t.text, 0, 0);
      }
      ctx.restore();
      x += t.w;
    }
    y += line.height;
  }
  ctx.restore();
  return {
    left: (cx - (boxW / 2 + pad) * fit) * unit,
    top: (cy - (boxH / 2 + pad) * fit) * unit,
    width: (boxW + 2 * pad) * fit * unit,
    height: (boxH + 2 * pad) * fit * unit,
  };
}
