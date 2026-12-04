import { useEffect, useState } from "react";
import {
  PRESET_NORMAL,
  PRESET_TIKTOK,
  type GlobalStyle,
  type SubtitleMode,
  type AnimationType,
} from "@re-text/core";
import { useProjectStore } from "../stores/useProjectStore";
import { importFont, localFonts } from "../lib/fonts";

type Preset = { name: string; style: GlobalStyle; mode: SubtitleMode };
const builtins: Preset[] = [
  {
    name: "Minimal",
    style: { ...PRESET_NORMAL, animation: "none" },
    mode: "normal",
  },
  {
    name: "Karaoke",
    style: { ...PRESET_NORMAL, animation: "karaoke", activeColor: "#ffcf54" },
    mode: "normal",
  },
  {
    name: "Bold Pop",
    style: { ...PRESET_TIKTOK, animation: "pop" },
    mode: "tiktok",
  },
];
const key = "retext.style-presets.v1";
function range(
  label: string,
  value: number,
  min: number,
  max: number,
  set: (v: number) => void,
  step = 1,
) {
  return (
    <label>
      {label} <output>{value}</output>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => set(+e.target.value)}
      />
    </label>
  );
}
export default function StylePanel() {
  const project = useProjectStore((s) => s.project),
    selected = useProjectStore((s) => s.selectedSegmentId);
  const scope = useProjectStore((s) => s.styleScope),
    setScope = useProjectStore((s) => s.setStyleScope);
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [fonts, setFonts] = useState<string[]>([]),
    [name, setName] = useState(""),
    [message, setMessage] = useState("");
  const [saved, setSaved] = useState<Preset[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) || "[]");
    } catch {
      return [];
    }
  });
  useEffect(() => {
    localFonts.then(setFonts).catch((e) => setMessage(String(e)));
  }, []);
  if (!project)
    return <p className="p-4 text-sm">Pilih video untuk mengatur subtitle.</p>;
  const line = project.segments.find((s) => s.id === selected),
    perLine = scope === "line";
  const gs = { ...project.globalStyle, ...(perLine ? line?.style : {}) };
  const store = useProjectStore.getState();
  function update(patch: Partial<GlobalStyle>) {
    if (perLine && line)
      store.updateSegment(line.id, { style: { ...line.style, ...patch } });
    else if (!perLine) store.updateGlobalStyle(patch);
  }
  const color = (label: string, value: string, set: (v: string) => void) => (
    <label>
      {label}
      <input
        type="color"
        value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  );
  return (
    <section className="style-inspector">
      <header>
        <h2>Gaya subtitle</h2>
        <select
          aria-label="Cakupan gaya"
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
        >
          <option value="global">Seluruh video</option>
          <option value="line">Baris terpilih</option>
        </select>
      </header>
      {perLine && (
        <p>
          {line
            ? line.words.map((w) => w.text).join(" ")
            : "Pilih baris di daftar subtitle atau timeline."}
        </p>
      )}
      <fieldset disabled={perLine && !line}>
        {perLine && line && (
          <button
            onClick={() => store.updateSegment(line.id, { style: undefined })}
          >
            Ikuti gaya video
          </button>
        )}
        {!perLine && (
          <>
            <label>
              Preset
              <select
                value=""
                onChange={(e) => {
                  const p = [...builtins, ...saved][+e.target.value];
                  store.updateGlobalStyle({
                    ...PRESET_NORMAL,
                    position: undefined,
                    importedFont: undefined,
                    entrance: undefined,
                    spacing: undefined,
                    widthPercent: undefined,
                    uppercase: undefined,
                    textAlign: undefined,
                    intensity: undefined,
                    effectMs: undefined,
                    activeColor: undefined,
                    bgOpacity: undefined,
                    animation: "none",
                    ...p.style,
                  });
                  store.setMode(p.mode);
                }}
              >
                <option value="" disabled>
                  Pilih preset
                </option>
                {[...builtins, ...saved].map((p, i) => (
                  <option key={i} value={i}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tampilan
              <select
                value={project.mode}
                onChange={(e) => store.setMode(e.target.value as SubtitleMode)}
              >
                <option value="normal">Satu baris</option>
                <option value="tiktok">Satu kata</option>
              </select>
            </label>
          </>
        )}
        <details open>
          <summary>Tipografi</summary>
          <label>
            Font
            <input
              list="subtitle-fonts"
              key={gs.fontFamily}
              defaultValue={gs.fontFamily}
              onBlur={(e) =>
                e.target.value.trim() &&
                update({
                  fontFamily: e.target.value.trim(),
                  importedFont: fonts.includes(e.target.value.trim())
                    ? e.target.value.trim()
                    : undefined,
                })
              }
            />
          </label>
          <button
            onClick={async () => {
              try {
                const api = window as Window & {
                  queryLocalFonts?: () => Promise<{ family: string }[]>;
                };
                if (!api.queryLocalFonts) {
                  setMessage(
                    "Ketik nama font perangkat atau impor berkas font.",
                  );
                  return;
                }
                setSystemFonts(
                  [
                    ...new Set(
                      (await api.queryLocalFonts()).map((font) => font.family),
                    ),
                  ].sort(),
                );
                setMessage("Daftar font perangkat tersedia pada kolom Font.");
              } catch (e) {
                setMessage(String(e));
              }
            }}
          >
            Tampilkan font perangkat
          </button>
          <p style={{ fontFamily: gs.fontFamily, fontWeight: gs.fontWeight }}>
            {(line ?? project.segments[0])?.words.map((w) => w.text).join(" ")}
          </p>
          <datalist id="subtitle-fonts">
            {[
              ...new Set([
                "Arial",
                "Georgia",
                "Impact",
                "Segoe UI",
                "Inter",
                ...systemFonts,
                ...fonts,
              ]),
            ].map((f) => (
              <option key={f}>{f}</option>
            ))}
          </datalist>
          {gs.importedFont === gs.fontFamily &&
            !fonts.includes(gs.fontFamily) && (
              <p>
                Font {gs.fontFamily} perlu diimpor kembali di perangkat ini.
              </p>
            )}
          <label>
            Impor TTF / OTF
            <input
              type="file"
              accept=".ttf,.otf"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  const f = await importFont(file);
                  setFonts((list) => [...list, f]);
                  update({ fontFamily: f, importedFont: f });
                  setMessage("");
                } catch (err) {
                  setMessage(String(err));
                }
              }}
            />
          </label>
          {range("Ukuran", gs.fontSize, 16, 180, (v) =>
            update({ fontSize: v }),
          )}
          <label>
            Ketebalan
            <select
              value={gs.fontWeight}
              onChange={(e) =>
                update({ fontWeight: +e.target.value as 400 | 700 })
              }
            >
              <option value="400">Reguler</option>
              <option value="700">Tebal</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={!!gs.uppercase}
              onChange={(e) => update({ uppercase: e.target.checked })}
            />{" "}
            Huruf kapital
          </label>
          {range("Spasi huruf", gs.spacing ?? 0, 0, 12, (v) =>
            update({ spacing: v }),
          )}
          {range(
            "Tinggi baris",
            gs.lineHeight,
            1,
            2,
            (v) => update({ lineHeight: v }),
            0.05,
          )}
        </details>
        <details>
          <summary>Warna dan latar</summary>
          {color("Teks", gs.color, (color) => update({ color }))}
          {color("Kata karaoke", gs.activeColor ?? "#ffcf54", (activeColor) =>
            update({ activeColor }),
          )}
          {color("Garis tepi", gs.strokeColor, (strokeColor) =>
            update({ strokeColor }),
          )}
          {range("Tebal garis", gs.strokeWidth, 0, 10, (strokeWidth) =>
            update({ strokeWidth }),
          )}
          {color("Latar", gs.bgColor, (bgColor) => update({ bgColor }))}
          {range(
            "Opasitas latar",
            gs.bgOpacity ?? 1,
            0,
            1,
            (bgOpacity) => update({ bgOpacity }),
            0.05,
          )}
          {range("Padding", gs.bgPadding, 0, 40, (bgPadding) =>
            update({ bgPadding }),
          )}
          {range("Radius", gs.bgRadius, 0, 36, (bgRadius) =>
            update({ bgRadius }),
          )}
          {color("Warna bayangan", gs.shadow.color, (color) =>
            update({ shadow: { ...gs.shadow, color } }),
          )}
          {range("Offset X", gs.shadow.x, -20, 20, (x) =>
            update({ shadow: { ...gs.shadow, x } }),
          )}
          {range("Offset Y", gs.shadow.y, -20, 20, (y) =>
            update({ shadow: { ...gs.shadow, y } }),
          )}
          {range("Bayangan", gs.shadow.blur, 0, 24, (blur) =>
            update({ shadow: { ...gs.shadow, blur } }),
          )}
        </details>
        <details open>
          <summary>Posisi dan tata letak</summary>
          <div className="flex gap-1">
            {["Atas", "Tengah", "Bawah"].map((v, i) => (
              <button
                key={v}
                onClick={() =>
                  update({ position: { x: 0.5, y: [0.12, 0.5, 0.89][i] } })
                }
              >
                {v}
              </button>
            ))}
          </div>
          {range("Lebar (%)", gs.widthPercent ?? 90, 30, 100, (widthPercent) =>
            update({ widthPercent }),
          )}
          <label>
            Perataan
            <select
              value={gs.textAlign ?? "center"}
              onChange={(e) =>
                update({
                  textAlign: e.target.value as GlobalStyle["textAlign"],
                })
              }
            >
              <option value="left">Kiri</option>
              <option value="center">Tengah</option>
              <option value="right">Kanan</option>
            </select>
          </label>
        </details>
        <details>
          <summary>Animasi</summary>
          <label>
            Masuk baris
            <select
              value={gs.entrance ?? "none"}
              onChange={(e) =>
                update({ entrance: e.target.value as GlobalStyle["entrance"] })
              }
            >
              {["none", "fade", "slide"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          <label>
            Kata aktif
            <select
              value={gs.animation ?? "none"}
              onChange={(e) =>
                update({ animation: e.target.value as AnimationType })
              }
            >
              {["none", "pop", "bounce", "karaoke", "fade"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </label>
          {range(
            "Durasi (ms)",
            gs.effectMs ?? 220,
            50,
            800,
            (effectMs) => update({ effectMs }),
            10,
          )}
          {range(
            "Intensitas gerak (%)",
            gs.intensity ?? 100,
            0,
            150,
            (intensity) => update({ intensity }),
          )}
        </details>
        {!perLine && (
          <div>
            <label>
              Nama preset
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button
              disabled={!name.trim()}
              onClick={() => {
                const next = [
                  ...saved.filter((p) => p.name !== name.trim()),
                  { name: name.trim(), style: gs, mode: project.mode },
                ];
                try {
                  localStorage.setItem(key, JSON.stringify(next));
                  setSaved(next);
                  setName("");
                  setMessage("Preset tersimpan.");
                } catch (e) {
                  setMessage(String(e));
                }
              }}
            >
              Simpan preset
            </button>
          </div>
        )}
      </fieldset>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
