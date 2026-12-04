use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::Emitter;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Word {
    pub id: String,
    pub text: String,
    pub start: f64,
    pub end: f64,
    pub confidence: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TranscribeResult {
    pub words: Vec<Word>,
    pub segments: Vec<Segment>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Segment {
    pub id: String,
    pub words: Vec<Word>,
    pub start: f64,
    pub end: f64,
}

fn gen_id(prefix: &str) -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let rand = (nanos % 100000) as u32;
    format!("{}_{}_{}", prefix, nanos % 1000000, rand)
}

/// Merge speech-active frames into (start,end) regions within [a,b].
/// Gaps <0.25s are merged (intra-word pauses); blips <0.09s are dropped as noise.
fn vad_regions(frame_e: &[f32], thr: f32, hop: usize, sr: f64, a: f64, b: f64) -> Vec<(f64, f64)> {
    let n = frame_e.len();
    if n == 0 { return vec![]; }
    let t_of = |fi: usize| fi as f64 * hop as f64 / sr;
    let lo = thr * 0.7;
    let active = |fi: usize| -> bool {
        if fi >= n { return false; }
        if frame_e[fi] > thr { return true; }
        let ah = fi > 0 && frame_e[fi - 1] > lo;
        let bh = fi + 1 < n && frame_e[fi + 1] > lo;
        frame_e[fi] > lo && (ah || bh)
    };
    let ia = ((a * sr / hop as f64).floor() as isize).clamp(0, n as isize - 1) as usize;
    let ib = ((b * sr / hop as f64).ceil() as isize).clamp(0, n as isize - 1) as usize;
    let (ia, ib) = if ia <= ib { (ia, ib) } else { (ib, ia) };
    let mut regs: Vec<(f64, f64)> = vec![];
    let mut cur: Option<usize> = None;
    for fi in ia..=ib {
        if active(fi) {
            if cur.is_none() { cur = Some(fi); }
        } else if let Some(s) = cur.take() {
            regs.push((t_of(s), t_of(fi) + 0.01));
        }
    }
    if let Some(s) = cur { regs.push((t_of(s), t_of(ib) + 0.02)); }
    let mut m: Vec<(f64, f64)> = vec![];
    for (s, e) in regs {
        if let Some(last) = m.last_mut() {
            if s - last.1 < 0.25 { last.1 = e; continue; }
        }
        m.push((s, e));
    }
    m.into_iter()
        .map(|(start, end)| (start.max(a), end.min(b)))
        .filter(|(start, end)| end - start >= 0.09)
        .collect()
}

/// Distribute n slots (weighted by char length) over speech-active regions.
/// Falls back to uniform spacing over [a,b] when no active region is found.
fn distribute_slots(n: usize, weights: &[f64], a: f64, b: f64, regions: &[(f64, f64)]) -> Vec<(f64, f64)> {
    if n == 0 { return vec![]; }
    let fallback = [(a, b)];
    let regions = if regions.is_empty() { &fallback[..] } else { regions };
    let total_weight: f64 = weights.iter().sum();
    let total_duration: f64 = regions.iter().map(|(start, end)| end - start).sum();
    let mut region = 0;
    let mut elapsed = 0.0;
    let mut time_at = |position: f64, is_start: bool| {
        while region + 1 < regions.len() {
            let boundary = elapsed + regions[region].1 - regions[region].0;
            if position < boundary || (position == boundary && !is_start) {
                break;
            }
            elapsed = boundary;
            region += 1;
        }
        let (start, end) = regions[region];
        (start + position - elapsed).clamp(start, end)
    };
    let mut used_weight = 0.0;
    weights.iter().map(|weight| {
        let start = time_at(total_duration * used_weight / total_weight, true);
        used_weight += weight;
        let end = time_at(total_duration * used_weight / total_weight, false);
        (start, end)
    }).collect()
}
static CANCEL_FLAG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn is_cancelled() -> bool {
    CANCEL_FLAG.load(std::sync::atomic::Ordering::SeqCst)
}

#[tauri::command]
pub fn cancel_transcribe() -> Result<(), String> {
    CANCEL_FLAG.store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

/// Transcribe WAV 16k mono via whisper-rs (whisper.cpp) — FR3.1/3.3
/// Supports CPU + CUDA/Vulkan via whisper-rs features (auto-detected at build time)
#[tauri::command]
pub async fn transcribe(
    wav_path: String,
    model_path: String,
    language: Option<String>,
) -> Result<TranscribeResult, String> {
    // Validate paths — return error so caller knows exactly what went wrong
    if !Path::new(&wav_path).exists() {
        return Err(format!(
            "Input not found: {} — extractAudio gagal atau file WAV tidak ada. Cek video path & ffmpeg.",
            wav_path
        ));
    }
    if !Path::new(&model_path).exists() {
        return Err(format!(
            "Model not found: {} — download via model manager (task 3.2). Tried paths: {}",
            model_path, model_path
        ));
    }

    // Reset cancel flag
    CANCEL_FLAG.store(false, std::sync::atomic::Ordering::SeqCst);

    // Spawn blocking for CPU-heavy whisper (don't block Tauri async runtime)
    let wav = wav_path.clone();
    let model = model_path.clone();
    let lang = language.clone();
    let result = tokio::task::spawn_blocking(move || transcribe_blocking(&wav, &model, lang))
        .await
        .map_err(|e| format!("Join error: {}", e))??;

    // Clean flag after
    CANCEL_FLAG.store(false, std::sync::atomic::Ordering::SeqCst);
    Ok(result)
}

fn transcribe_blocking(
    wav_path: &str,
    model_path: &str,
    language: Option<String>,
) -> Result<TranscribeResult, String> {
    // 1. Load WAV via hound — expect 16k mono pcm_s16le (produced by ffmpeg.rs extract_audio)
    let reader = hound::WavReader::open(wav_path).map_err(|e| format!("Failed to open WAV {}: {}", wav_path, e))?;
    let spec = reader.spec();
    if spec.sample_rate != 16000 {
        eprintln!("Warning: WAV sample_rate {} != 16000, will still transcribe but accuracy may drop", spec.sample_rate);
    }
    if spec.channels != 1 {
        eprintln!("Warning: WAV channels {} !=1, will downmix if needed", spec.channels);
    }
    // Collect i16 samples
    let samples_i16: Vec<i16> = reader
        .into_samples::<i16>()
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to read WAV samples: {}", e))?;

    if samples_i16.is_empty() {
        return Err("WAV has no samples".into());
    }

    // Handle stereo if needed (should not happen as we produce mono, but handle for robustness)
    let mono_i16: Vec<i16> = if spec.channels == 2 {
        // Downmix stereo i16 to mono by averaging
        let mut mono = Vec::with_capacity(samples_i16.len() / 2);
        for chunk in samples_i16.chunks(2) {
            if chunk.len() == 2 {
                let avg = ((chunk[0] as i32 + chunk[1] as i32) / 2) as i16;
                mono.push(avg);
            }
        }
        mono
    } else {
        samples_i16
    };

    // Convert i16 → f32 0..1 via whisper_rs utility
    let mut samples_f32 = vec![0.0f32; mono_i16.len()];
    whisper_rs::convert_integer_to_float_audio(&mono_i16, &mut samples_f32)
        .map_err(|e| format!("convert_integer_to_float_audio failed: {:?}", e))?;
    // Log wav stats for debug 0 segments
    {
        let max_amp = samples_f32.iter().map(|x| x.abs()).fold(0.0f32, f32::max);
        let rms: f32 = (samples_f32.iter().map(|x| x * x).sum::<f32>() / samples_f32.len() as f32).sqrt();
        eprintln!(
            "whisper wav stats: wav={} samples={} duration={:.2}s max_amp={:.4} rms={:.4} sample_rate={} channels={}",
            wav_path,
            samples_f32.len(),
            samples_f32.len() as f64 / 16000.0,
            max_amp,
            rms,
            spec.sample_rate,
            spec.channels
        );
        if max_amp < 0.005 {
            eprintln!("warning: wav max_amp very low ({:.4}), audio may be silent or muted, check video has audio track", max_amp);
        }
        if rms < 0.001 {
            eprintln!("warning: wav rms very low, likely silent");
        }
    }

    // Frame-energy map (10ms hop, 20ms window) shared by timestamp interpolation
    // and the post-pass VAD snap. Computed once here so both stages agree.
    let vad_sr = 16000.0f64;
    let vad_hop = 160usize;
    let vad_flen = vad_hop;
    let vad_n = samples_f32.len().div_ceil(vad_hop);
    let mut vad_e: Vec<f32> = Vec::with_capacity(vad_n);
    {
        for f in 0..vad_n {
            let s = f * vad_hop;
            let e = (s + vad_flen).min(samples_f32.len());
            let mut acc: f32 = 0.0;
            for &v in &samples_f32[s..e] { acc += v * v; }
            let r = (acc / (e - s).max(1) as f32).sqrt();
            vad_e.push(r);
        }
    }
    let vad_overall: f64 = vad_e.iter().map(|x| *x as f64).sum::<f64>() / vad_n as f64;
    let vad_thr: f32 = (vad_overall * 0.12).clamp(0.003, 0.015) as f32;
    let vad_t_of = |fi: usize| fi as f64 * vad_hop as f64 / vad_sr;
    let vad_idx_of = |t: f64| ((t * vad_sr / vad_hop as f64).floor() as isize).clamp(0, vad_n as isize - 1) as usize;
    let vad_speech = |fi: usize| -> bool {
        if fi >= vad_n { return false; }
        if vad_e[fi] > vad_thr { return true; }
        let lo = vad_thr * 0.7;
        let a = fi > 0 && vad_e[fi - 1] > lo;
        let b = fi + 1 < vad_n && vad_e[fi + 1] > lo;
        vad_e[fi] > lo && (a || b)
    };

    // 2. Load model context — CPU by default, GPU via features (cuda/vulkan/metal)
    // For Windows, whisper.cpp will auto-use CUDA/Vulkan if model supports and GPU available; we just use default params
    let ctx_params = whisper_rs::WhisperContextParameters::default();
    // Note: use_gpu is controlled via cargo features (cuda/vulkan), not runtime param in 0.16
    // For now, default CPU; GPU will be enabled when built with --features cuda/vulkan

    let is_large = model_path.contains("large");
    let is_turbo = model_path.contains("turbo");

    // Large/v3-turbo models are known to crash with STATUS_ACCESS_VIOLATION on CPU-only systems
    // This is a whisper.cpp bug, not our code — see whisper.cpp issues #3723, faster-whisper #71
    // Workaround: use minimum threads and Greedy decoding
    if is_large {
        eprintln!("WARNING: large-v3-turbo model is unstable on CPU-only systems (known whisper.cpp bug). Use small-q5_0 for reliable results.");
    }

    let ctx = whisper_rs::WhisperContext::new_with_params(model_path, ctx_params)
        .map_err(|e| format!("Failed to load whisper model {}: {:?}", model_path, e))?;

    let mut state = ctx
        .create_state()
        .map_err(|e| format!("Failed to create whisper state: {:?}", e))?;

    // 3. FullParams — use BeamSearch like Python openai-whisper (more stable, less hallucinations)
    // Python: model.transcribe(path) defaults to beam_size=5, temp=0, no special thresholds
    // For large/turbo models: use Greedy + 1 thread to minimize crash risk (known whisper.cpp issue)

    // Threads: large/turbo models use 1 thread (absolute minimum to reduce crash risk)
    // Small/base/tiny can use up to 4 threads safely
    let n_threads = if is_large || is_turbo {
        1
    } else {
        std::thread::available_parallelism()
            .map(|n| n.get() as i32)
            .unwrap_or(4)
            .min(4)
    };

    // Large/turbo models MUST use Greedy — BeamSearch causes STATUS_ACCESS_VIOLATION
    let mut params = if is_large || is_turbo {
        eprintln!("whisper params: LARGE/TURBO MODEL → Greedy best_of=1 n_threads={} (BeamSearch causes crash)", n_threads);
        whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 1 })
    } else {
        whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::BeamSearch {
            beam_size: 5,
            patience: -1.0,
        })
    };

    params.set_n_threads(n_threads);
    params.set_translate(false);
    params.set_no_context(true);
    params.set_no_timestamps(false);
    params.set_single_segment(false);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    if is_large || is_turbo {
        // Minimal for large/turbo — Greedy only, no token timestamps, no extra thresholds
        params.set_token_timestamps(false);
        params.set_temperature(0.0);
        params.set_no_speech_thold(0.6);
        params.set_suppress_blank(true);
        params.set_suppress_nst(true);
    } else {
        params.set_token_timestamps(true);
        // Use whisper.cpp defaults for thresholds - python doesn't override these
        params.set_thold_pt(0.01);
        params.set_thold_ptsum(0.01);
        params.set_max_len(0);
        params.set_split_on_word(false);
        params.set_suppress_blank(true);
        params.set_suppress_nst(true);
        params.set_temperature(0.0);
        params.set_no_speech_thold(0.6);
        eprintln!("whisper params: beam_size=5 thold_pt=0.01 thold_ptsum=0.01 no_speech_thold=0.6 temp=0.0 suppress_blank/nst=true max_len=0 split_on_word=false n_threads={}", n_threads);
    }
    // Cancel support — NOT using set_abort_callback_safe due to memory corruption bug in whisper-rs 0.16
    // The FFI trampoline in set_abort_callback_safe double-boxes and casts incorrectly, causing STATUS_ACCESS_VIOLATION
    // Cancel is handled via CANCEL_FLAG checked manually in a future improvement, or via process drop

    // Language: auto if None or "auto" — but auto gives 0 segments with base/small/medium (see test_id.rs)
    // Workaround: force "id" (Indonesian) when auto is requested, since user's content is Indonesian
    // and explicit language consistently produces segments while auto yields 0 (even for jfk.wav en)
    // This matches the fix verified with test_app_params: auto 0 FAIL, id 18/31 SUCCESS
    let effective_lang = if let Some(lang) = language.as_deref() {
        if !lang.is_empty() && lang != "auto" {
            lang.to_string()
        } else {
            "id".to_string()
        }
    } else {
        "id".to_string()
    };
    if let Some(lang_id) = whisper_rs::get_lang_id(&effective_lang) {
        params.set_language(Some(&effective_lang));
        params.set_detect_language(false);
        eprintln!("whisper: using language = {} (id={}) [requested {:?} -> effective {}]", effective_lang, lang_id, language, effective_lang);
    } else {
        eprintln!("whisper: unknown effective language '{}', falling back to auto", effective_lang);
        params.set_language(None);
        params.set_detect_language(true);
    }

    // 4. Run model — measure time for FR3.6 target <1.2x realtime
    let start = std::time::Instant::now();
    state
        .full(params, &samples_f32)
        .map_err(|e| format!("whisper full failed: {:?}", e))?;
    let elapsed = start.elapsed();
    eprintln!(
        "whisper transcribe done: wav={} samples={} elapsed={:.2}s realtime_ratio={:.2}x",
        wav_path,
        samples_f32.len(),
        elapsed.as_secs_f64(),
        elapsed.as_secs_f64() / (samples_f32.len() as f64 / 16000.0)
    );

    // 5. Iterate segments → tokens → Words using safe API
    // Whisper provides segments with start/end in centiseconds (10ms), tokens with t0/t1
    let mut all_words: Vec<Word> = Vec::new();
    let mut out_segments: Vec<Segment> = Vec::new();
    // Raw whisper segment spans: display segments are built from these directly
    // (port of the proven auto-subtitle-api logic: whisper's own segment timing +
    // proportional split at max 7 words). Display text never merges across spans,
    // otherwise text from two utterances stacks (e.g. "lantanya? assalamualaikum").
    let mut raw_spans: Vec<(f64, f64)> = Vec::new();

    let mut seg_idx = 0;
    let mut iter_count = 0;
    for segment in state.as_iter() {
        if is_cancelled() {
            return Err("Transcription cancelled".into());
        }
        iter_count += 1;
        let seg_start = segment.start_timestamp() as f64 * 0.01; // centiseconds → seconds
        let seg_end = (segment.end_timestamp() as f64 * 0.01).min(samples_f32.len() as f64 / vad_sr);
        if seg_end <= seg_start || seg_start < 0.0 {
            continue;
        }
        let active = vad_regions(&vad_e, vad_thr, vad_hop, vad_sr, seg_start, seg_end);
        let peak = vad_e[vad_idx_of(seg_start)..=vad_idx_of(seg_end)]
            .iter().copied().fold(0.0, f32::max);
        if peak < 0.0005 {
            continue;
        }
        let seg_start = active.first().map_or(seg_start, |region| region.0);
        let seg_text: String = segment.to_str_lossy().unwrap_or_default().to_string();
        eprintln!("whisper debug: iter segment {} start_ts={} end_ts={} text='{}'",
            iter_count, seg_start, seg_end, seg_text);
        let seg_text_trimmed = seg_text.trim();
        if seg_text_trimmed.is_empty() {
            seg_idx += 1;
            continue;
        }
        // Skip hallucinations like [BLANK_AUDIO], [_BEG_], etc.
        if seg_text_trimmed.starts_with('[') && seg_text_trimmed.ends_with(']') {
            eprintln!("skip hallucination segment {}: {}", seg_idx, seg_text_trimmed);
            seg_idx += 1;
            continue;
        }
        let mut seg_words: Vec<Word> = Vec::new();
        let n_tokens = segment.n_tokens();

        // Use token-level timestamps when available (non-large models with set_token_timestamps(true))
        // Each token has t0/t1 in centiseconds from whisper.cpp. t0/t1 can be -1 when unavailable.
        if n_tokens > 0 {
            struct RawTok { text: String, t0: f64, t1: f64, prob: f64, valid: bool }
            let mut raws: Vec<RawTok> = Vec::new();
            for ti in 0..n_tokens {
                if let Some(token) = segment.get_token(ti) {
                    let td = token.token_data();
                    if td.id >= ctx.token_eot() {
                        continue;
                    }
                    let tok_text = token.to_str_lossy().unwrap_or_default().to_string();
                    // Skip special tokens like [_BEG_], [_TT_...], <|...|>
                    let tt = tok_text.trim();
                    if tt.is_empty() { continue; }
                    if tt.starts_with("[_") || tt.starts_with("<|") { continue; }
                    // whisper.cpp t0/t1 are in centiseconds; -1 means unavailable
                    let valid = !is_large && !is_turbo && td.t0 >= 0 && td.t1 > td.t0;
                    let t0 = if valid { td.t0 as f64 * 0.01 } else { -1.0 };
                    let t1 = if valid { td.t1 as f64 * 0.01 } else { -1.0 };
                    raws.push(RawTok { text: tok_text, t0, t1, prob: td.p as f64, valid });
                }
            }
            if raws.is_empty() {
                continue;
            }
            // Reject very uncertain text, or moderately uncertain text with weak speech evidence.
            let confidence = (raws.iter().map(|token| token.prob.max(1e-6).ln()).sum::<f64>()
                / raws.len() as f64).exp();
            if confidence < 0.20
                || (confidence < 0.45 && (active.is_empty() || segment.no_speech_probability() >= 0.6))
            {
                continue;
            }
            // Merge BPE subwords into words. A new word starts when token has leading
            // space (whisper returns " hello" or "Ġhello") — not only for single-space tokens.
            struct PendWord { text: String, start: f64, end: f64, prob_sum: f64, prob_n: i32, has_valid: bool }
            let mut pend: Option<PendWord> = None;
            let flush = |pend: &mut Option<PendWord>, out: &mut Vec<Word>| {
                if let Some(p) = pend.take() {
                    let txt = p.text.trim().to_string();
                    if !txt.is_empty() && !txt.starts_with('[') && !txt.starts_with("<|") {
                        out.push(Word {
                            id: gen_id("w"),
                            text: txt,
                            start: p.start,
                            end: p.end,
                            confidence: if p.prob_n > 0 { p.prob_sum / p.prob_n as f64 } else { 0.9 },
                        });
                    }
                }
            };
            let mut merged: Vec<Word> = Vec::new();
            for rt in &raws {
                // Detect word boundary: leading space / Ġ / Ċ indicates a new word
                let is_new_word = rt.text.starts_with(' ')
                    || rt.text.starts_with('Ġ')
                    || rt.text.starts_with("Ċ")
                    || rt.text.starts_with('\n')
                    || rt.text.starts_with('\t');
                // Clean visible text: strip BPE markers then trim
                let clean = rt.text
                    .trim_start_matches('Ġ')
                    .trim_start_matches('Ċ')
                    .trim();
                if clean.is_empty() { continue; }
                if is_new_word {
                    flush(&mut pend, &mut merged);
                    pend = Some(PendWord {
                        text: clean.to_string(),
                        start: rt.t0,
                        end: rt.t1,
                        prob_sum: rt.prob,
                        prob_n: 1,
                        has_valid: rt.valid,
                    });
                } else if let Some(p) = pend.as_mut() {
                    // Continuation subword: append without space, extend end time
                    p.text.push_str(clean);
                    if rt.valid {
                        if !p.has_valid { p.start = rt.t0; p.has_valid = true; }
                        p.end = rt.t1;
                    }
                    p.prob_sum += rt.prob;
                    p.prob_n += 1;
                } else {
                    pend = Some(PendWord {
                        text: clean.to_string(),
                        start: rt.t0,
                        end: rt.t1,
                        prob_sum: rt.prob,
                        prob_n: 1,
                        has_valid: rt.valid,
                    });
                }
            }
            flush(&mut pend, &mut merged);
            // Interpolate invalid timestamps inside this segment so words never appear at 0.0
            // or pile up: distribute evenly between nearest valid neighbours, clamped to segment bounds.
            if !merged.is_empty() {
                let n = merged.len();
                // First pass: clamp valid times into segment bounds
                for w in merged.iter_mut() {
                    if w.start >= 0.0 {
                        w.start = w.start.clamp(seg_start, seg_end);
                    }
                    if w.end >= 0.0 {
                        w.end = w.end.clamp(seg_start, seg_end);
                    }
                    if w.start >= 0.0 && w.end >= 0.0 && w.end <= w.start {
                        w.end = (w.start + 0.18).min(seg_end);
                    }
                }
                // Second pass: fill invalid slots with VAD-aware distribution.
                // Uniform spacing would plant words inside silence gaps (e.g. a word
                // after a pause lands late). Instead lay words over speech-active
                // regions only, weighted by char length.
                let mut i = 0;
                while i < n {
                    if merged[i].start >= 0.0 && merged[i].end >= 0.0 {
                        i += 1;
                        continue;
                    }
                    // Find run of invalid [i, j)
                    let mut j = i;
                    while j < n && !(merged[j].start >= 0.0 && merged[j].end >= 0.0) { j += 1; }
                    let a = if i > 0 { merged[i - 1].end.max(seg_start) } else { seg_start };
                    let b = if j < n { merged[j].start.min(seg_end) } else { seg_end };
                    let (a, b) = if b > a { (a, b) } else { (seg_start, seg_end) };
                    let weights: Vec<f64> = (i..j).map(|idx| merged[idx].text.len().max(1) as f64).collect();
                    let regs = vad_regions(&vad_e, vad_thr, vad_hop, vad_sr, a, b);
                    let slots = distribute_slots(j - i, &weights, a, b, &regs);
                    for (k, idx) in (i..j).enumerate() {
                        merged[idx].start = slots[k].0;
                        merged[idx].end = slots[k].1;
                    }
                    i = j;
                }
                // Third pass: enforce monotonic non-overlapping order
                merged.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());
                for k in 1..n {
                    if merged[k].start < merged[k - 1].end {
                        merged[k].start = merged[k - 1].end + 0.01;
                        if merged[k].end <= merged[k].start {
                            merged[k].end = merged[k].start + 0.12;
                        }
                    }
                }
                for w in merged {
                    if w.text.is_empty() { continue; }
                    seg_words.push(w.clone());
                    all_words.push(w);
                }
            }
        } else {
            // Fallback (no tokens, e.g. large/turbo models): split segment text and
            // distribute over speech-active regions so pauses don't shift words late.
            let words_raw: Vec<&str> = seg_text.split_whitespace().collect();
            if !words_raw.is_empty() {
                let weights: Vec<f64> = words_raw.iter().map(|w| w.len().max(1) as f64).collect();
                let regs = &active;
                let slots = distribute_slots(words_raw.len(), &weights, seg_start, seg_end, regs);
                for (i, w) in words_raw.iter().enumerate() {
                    let word = Word {
                        id: gen_id("w"),
                        text: w.to_string(),
                        start: slots[i].0,
                        end: slots[i].1,
                        confidence: 0.9,
                    };
                    seg_words.push(word.clone());
                    all_words.push(word);
                }
            }
        }

        if seg_words.is_empty() {
            seg_idx += 1;
            continue;
        }
        // Sort words by start time (should already be sorted)
        seg_words.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());

        // A decoder boundary can cut through the final syllable. Follow activity
        // already present at the boundary, stopping at silence or the next cue.
        if let Some(last) = seg_words.last_mut() {
            let next_start = state.get_segment(segment.segment_index() + 1)
                .map(|next| next.start_timestamp() as f64 * 0.01)
                .unwrap_or(samples_f32.len() as f64 / vad_sr);
            if last.confidence >= 0.5 && (last.end - seg_end).abs() < 0.16 {
                let edge = vad_idx_of(seg_end);
                let limit = vad_idx_of(next_start.min(seg_end + 1.2));
                if limit > edge && vad_speech(edge) {
                    let mut last_active = edge;
                    for fi in edge..=limit {
                        if vad_speech(fi) { last_active = fi; }
                        else if fi - last_active >= 10 { break; }
                    }
                    // A sustained background without an observed offset is ambiguous.
                    if last_active + 10 <= limit {
                        last.end = last.end.max(vad_t_of(last_active + 1).min(next_start));
                        if let Some(flat) = all_words.last_mut() { flat.end = last.end; }
                    }
                }
            }
        }
        let seg = Segment {
            id: gen_id("s"),
            words: seg_words,
            start: seg_start,
            end: seg_end,
        };
        out_segments.push(seg);
        raw_spans.push((seg_start, seg_end));
        seg_idx += 1;
    }
    eprintln!(
        "whisper raw segments: all_words={} out_segments={} seg_idx_total={}",
        all_words.len(),
        out_segments.len(),
        seg_idx
    );
    if all_words.is_empty() && out_segments.is_empty() {
        eprintln!("warning: no raw segments from Whisper — audio may be silent (max_amp low) or language mismatch, try model tiny/base or language id");
    }

    // Post-process: sort all words, clean hallucinations, group into segments (pause >500ms or max 20 words) — FR3.3
    all_words.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());

    // Clean hallucinations: remove empty, special tokens, overly repeated
    let mut cleaned_words: Vec<Word> = Vec::new();
    for w in all_words {
        let t = w.text.trim();
        if t.is_empty() { continue; }
        if t.starts_with('[') && t.ends_with(']') { continue; }
        if t.starts_with("<|") { continue; }
        // Filter overly long tokens (likely hallucination)
        if t.len() > 50 { continue; }
        // Filter repeated single char like "aaa" (3+ same char)
        if t.chars().collect::<Vec<_>>().windows(3).any(|win| win[0]==win[1] && win[1]==win[2] && win[0].is_alphabetic()) {
            if t.chars().all(|c| c == t.chars().next().unwrap()) && t.len() >= 3 {
                continue;
            }
        }
        // Ensure end > start (minimum 50ms per word)
        let start = w.start;
        let end = w.end.max(start + 0.05);
        let word = Word { text: t.to_string(), start, end, ..w };
        cleaned_words.push(word);
    }
    // De-duplicate repeats (whisper stutter/hallucination):
    // - identical consecutive words overlapping in time (same token emitted twice)
    // - identical consecutive words with a short gap (<0.4s): spoken stutter, keep first
    //   (guard len>2 so legit particles like "ya ya" survive)
    // - immediate phrase repeats of 3+ words (hallucination loop), keep first occurrence
    fn norm_txt(s: &str) -> String {
        s.trim().trim_matches(|c: char| ".,?!…;:\"'()".contains(c)).to_lowercase()
    }
    let mut deduped: Vec<Word> = Vec::new();
    for w in cleaned_words {
        if let Some(last) = deduped.last() {
            let same = norm_txt(&last.text) == norm_txt(&w.text) && !norm_txt(&w.text).is_empty();
            let gap = w.start - last.end;
            if same && (gap.abs() < 0.05 || (gap >= 0.0 && gap < 0.4 && w.text.len() > 2)) {
                continue;
            }
        }
        deduped.push(w);
    }
    // Drop immediate phrase repeats: [...A B C...][...A B C...] keep the first block.
    // Compares normalized word sequences of length 3..=6 back-to-back within 3s.
    let mut norepeat: Vec<Word> = Vec::new();
    let mut i = 0usize;
    while i < deduped.len() {
        let mut skip = 0usize;
        for n in (3..=6).rev() {
            if i >= n && i + n <= deduped.len() {
                let span_ok = deduped[i + n - 1].end - deduped[i].start < 8.0
                    && deduped[i].start - deduped[i - 1].end < 3.0;
                if span_ok {
                    let prev_seq: Vec<String> = deduped[i - n..i].iter().map(|x| norm_txt(&x.text)).collect();
                    let cur_seq: Vec<String> = deduped[i..i + n].iter().map(|x| norm_txt(&x.text)).collect();
                    if !prev_seq.iter().any(|s| s.is_empty()) && prev_seq == cur_seq {
                        skip = n;
                        eprintln!("dedup phrase repeat: '{}' x{} @ {:.2}s",
                            prev_seq.join(" "), 2, deduped[i].start);
                        break;
                    }
                }
            }
        }
        if skip > 0 {
            i += skip;
        } else {
            norepeat.push(deduped[i].clone());
            i += 1;
        }
    }
    let deduped = norepeat;
    // Fix overlapping words — if current word starts before previous ends, clamp
    let mut fixed: Vec<Word> = Vec::new();
    for w in deduped {
        if let Some(last) = fixed.last_mut() {
            if w.start < last.end && w.start >= last.start {
                // Overlap: end previous word at current word start (with min 30ms)
                let new_end = (w.start - 0.03).max(last.start + 0.03);
                if new_end > last.start {
                    last.end = new_end;
                }
            }
        }
        fixed.push(w);
    }
    all_words = fixed;

    // If still no words but segments exist, fallback already handled
    if all_words.is_empty() && !out_segments.is_empty() {
        eprintln!("Warning: no words extracted after cleaning");
    }

    // --- Energy VAD snap (reuses the vad_* frame map computed before decoding).
    // Forward: pull each word start to its first sustained speech frame (fixes early).

    if !all_words.is_empty() && !samples_f32.is_empty() {
        let sr = vad_sr;
        let flen = vad_flen;
        let n_frames = vad_n;
        let t_of = &vad_t_of;
        let idx_of = &vad_idx_of;
        let is_speech = &vad_speech;
        let sustained_at = |fi: usize| -> bool {
            if !is_speech(fi) { return false; }
            fi + 2 < n_frames && is_speech(fi + 1) && is_speech(fi + 2)
        };
        let mut snapped = 0usize;
        let mut shift_sum = 0.0f64;

        for w in &mut all_words {
            let s_idx = idx_of(w.start);
            let e_idx = idx_of(w.end).max(s_idx);
            // Find first SUSTAINED speech frame in [start, end]: single-frame spikes
            // (clicks/noise) must not anchor the word start, or subs appear too early.
            let mut f_start: Option<usize> = None;
            for fi in s_idx..=e_idx.min(n_frames - 1) {
                if sustained_at(fi) { f_start = Some(fi); break; }
            }
            if let Some(fi) = f_start {
                let onset = t_of(fi);
                if onset > w.start && onset < w.end {
                    let sh = onset - w.start;
                    w.start = onset;
                    snapped += 1;
                    shift_sum += sh;
                }
            }
            // Find last speech frame in [start, end] for the end boundary
            let s2 = idx_of(w.start);
            let e2 = idx_of(w.end).max(s2);
            let mut f_end: Option<usize> = None;
            for fi in (s2..=e2.min(n_frames - 1)).rev() {
                if is_speech(fi) { f_end = Some(fi); break; }
            }
            if let Some(fi) = f_end {
                let frame_end = t_of(fi) + flen as f64 / sr;
                let cand = frame_end + 0.02;
                // Pull end BACK if trailing silence, or extend slightly if cut off
                if cand < w.end && cand > w.start + 0.08 {
                    w.end = cand;
                } else if cand > w.end && cand - w.end < 0.25 && w.end - w.start < 1.5 {
                    w.end = cand;
                }
            }
            if w.end <= w.start { w.end = w.start + 0.12; }
        }
        // Re-sort + resolve overlaps after snapping. Whisper token t1 is often
        // padded, so neighbours co-activate and the preview shows a sliding
        // 2-word window ("belajar jadi" -> "jadi emsi" -> ...). Shorten the previous word at the next
        // onset while preserving sustained final words.
        all_words.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());
        let mut overlap_fixed = 0usize;
        for k in 1..all_words.len() {
            let cs: f64 = all_words[k].start;
            let pe: f64 = all_words[k-1].end;
            if cs < pe {
                let ps: f64 = all_words[k-1].start;
                // Shorten previous word so it ends just before current starts
                let ne = (cs - 0.02).max(ps + 0.05);
                if ne < pe {
                    all_words[k-1].end = ne;
                    overlap_fixed += 1;
                }
                // Safety net if still overlapping (degenerate timestamps)
                if all_words[k].start < all_words[k-1].end {
                    let ns = all_words[k-1].end + 0.01;
                    all_words[k].start = ns;
                    if all_words[k].end <= ns {
                        all_words[k].end = ns + 0.12;
                    }
                }
            }
        }
        if overlap_fixed > 0 {
            eprintln!("timing: resolved {} overlapping word pairs (post-VAD)", overlap_fixed);
        }
        if snapped > 0 {
            eprintln!("vad snap: thr={:.4} overall_rms={:.4} fwd {}/{} words avg_shift={:.3}s",
                vad_thr, vad_overall, snapped, all_words.len(),
                shift_sum / snapped as f64);
        } else {
            eprintln!("vad snap: thr={:.4} overall_rms={:.4} no shift (audio already tight or silent)", vad_thr, vad_overall);
        }
    }

    // Display cues use the same aligned word times as the editor.
    let duration = samples_f32.len() as f64 / vad_sr;
    for word in &mut all_words {
        word.end = word.end.min(duration);
    }
    all_words.retain(|word| word.start < word.end);
    let mut grouped_segments = Vec::new();
    if !all_words.is_empty() {
        const MAX_WORDS: usize = 7;
        // Max 30 chars per display line so subtitles never crowd the screen:
        // keep adding words while the joined text fits, otherwise the next word
        // starts a new segment (e.g. 3 words / 45 chars -> "w1 w2" + "w3").
        const MAX_CHARS: usize = 30;
        // Bucket word indices per raw span (span containing the word start;
        // nearest span by start distance on miss, e.g. after VAD moves).
        let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); raw_spans.len().max(1)];
        if raw_spans.is_empty() {
            buckets[0] = (0..all_words.len()).collect();
        } else {
            for (wi, w) in all_words.iter().enumerate() {
                let mut best: Option<usize> = None;
                for (si, (ss, se)) in raw_spans.iter().enumerate() {
                    if w.start >= *ss && w.start < *se { best = Some(si); break; }
                }
                let si = match best {
                    Some(s) => s,
                    None => {
                        let mut bi = 0usize;
                        let mut bd = f64::INFINITY;
                        for (sj, (ss, _)) in raw_spans.iter().enumerate() {
                            let d = (w.start - *ss).abs();
                            if d < bd { bd = d; bi = sj; }
                        }
                        bi
                    }
                };
                buckets[si].push(wi);
            }
        }
        for indices in buckets {
            let mut words: Vec<Word> = Vec::new();
            let mut chars = 0;
            for index in indices {
                let word = &all_words[index];
                let len = word.text.chars().count();
                if let Some(previous) = words.last() {
                    if words.len() >= MAX_WORDS || chars + 1 + len > MAX_CHARS
                        || word.start - previous.end >= 0.5
                    {
                        grouped_segments.push(Segment {
                            id: gen_id("s"),
                            start: words[0].start,
                            end: previous.end,
                            words: std::mem::take(&mut words),
                        });
                        chars = 0;
                    }
                }
                chars += len + usize::from(!words.is_empty());
                words.push(word.clone());
            }
            if let (Some(first), Some(last)) = (words.first(), words.last()) {
                grouped_segments.push(Segment {
                    id: gen_id("s"),
                    start: first.start,
                    end: last.end,
                    words,
                });
            }
        }
        // Enforce non-overlapping segments: each segment starts after previous ends.
        // This kills the "numpuk" (stacked) subtitles in preview.
        grouped_segments.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());
        for k in 1..grouped_segments.len() {
            let curr_start: f64 = grouped_segments[k].start;
            let prev_end: f64 = grouped_segments[k-1].end;
            let prev_start: f64 = grouped_segments[k-1].start;
            if curr_start < prev_end {
                let cut = (curr_start - 0.04).max(prev_start + 0.2);
                let prev = &mut grouped_segments[k-1];
                prev.end = cut;
                // Clamp words of previous segment inside its new bounds
                for ww in prev.words.iter_mut() {
                    if ww.end > cut { ww.end = cut; }
                    if ww.start > ww.end { ww.start = (ww.end - 0.08).max(prev.start); }
                }
            }
        }
        // Verify word timestamps within duration
        let duration = samples_f32.len() as f64 / 16000.0;
        for w in &all_words {
            if w.start < -0.1 || w.end > duration + 1.0 {
                eprintln!("Warning: word timestamp out of bounds: {} [{:.2}-{:.2}] duration {:.2}", w.text, w.start, w.end, duration);
            }
        }
        out_segments = grouped_segments;
    } else {
        out_segments.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());
    }

    out_segments.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());
    all_words.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap());

    // Explicit cleanup — drop state first, then context to free memory in controlled order
    // This helps prevent crash on large models where whisper.cpp may access freed memory
    drop(state);
    drop(ctx);

    let result = TranscribeResult {
        words: all_words,
        segments: out_segments,
    };

    if is_large || is_turbo {
        eprintln!("whisper: large/turbo transcription completed — {} segments, {} words (n_threads=1, Greedy)", result.segments.len(), result.words.len());
    }

    Ok(result)
}

#[tauri::command]
pub fn list_models(models_dir: String) -> Result<Vec<ModelInfo>, String> {
    let dir = std::path::Path::new(&models_dir);
    // List .bin files with size — if dir doesn't exist, start with empty and still return defaults
    let mut out = Vec::new();
    if dir.exists() {
        let entries = std::fs::read_dir(dir).map_err(|e| format!("Failed to read models dir: {}", e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) == Some("bin") {
            let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("unknown").to_string();
            let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            let size_mb = (size / (1024 * 1024)) as u32;
            out.push(ModelInfo {
                name: name.clone(),
                size_mb,
                path: path.to_string_lossy().to_string(),
                downloaded: true,
            });
        }
    }
    }
    // Ensure default models appear even if not downloaded (for UI) — includes turbo same as Python
    let defaults = vec![
        ("ggml-tiny", 39),
        ("ggml-base", 74),
        ("ggml-small-q5_0", 100),
        ("ggml-small", 148),
        ("ggml-medium-q5_0", 350),
        ("ggml-large-v3-turbo-q5_0", 547),
        ("ggml-large-v3-turbo", 809),
    ];
    for (n, sz) in defaults {
        if !out.iter().any(|m: &ModelInfo| m.path.contains(n)) {
            out.push(ModelInfo {
                name: n.replace("ggml-", ""),
                size_mb: sz,
                path: dir.join(format!("{}.bin", n)).to_string_lossy().to_string(),
                downloaded: false,
            });
        }
    }
    out.sort_by(|a, b| a.size_mb.cmp(&b.size_mb));
    Ok(out)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ModelInfo {
    pub name: String,
    pub size_mb: u32,
    pub path: String,
    pub downloaded: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DownloadProgress {
    pub filename: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: f32,
}

/// Download model with resume, progress, cancel, SHA256 verify — FR3.2
/// URL is huggingface, models_dir is %APPDATA%/re-text/models, filename like ggml-small-q5_0.bin
/// Emits `download_progress` events via Tauri window
#[tauri::command]
pub async fn download_model(
    window: tauri::Window,
    url: String,
    models_dir: String,
    filename: String,
    expected_sha256: Option<String>,
) -> Result<String, String> {
    use futures_util::StreamExt;
    use sha2::{Sha256, Digest};
    use tokio::io::AsyncWriteExt;

    let dir = std::path::PathBuf::from(&models_dir);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create models dir: {}", e))?;
    let dest = dir.join(&filename);
    let dest_str = dest.to_string_lossy().to_string();

    // Check existing file size for resume
    let existing_size = if dest.exists() {
        std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };

    // For testing resume: if we already have full file, verify SHA and return
    if existing_size > 0 {
        // Check if file is already complete by trying to get Content-Length via HEAD?
        // For now, if file exists and expected_sha256 matches, we can skip
        if let Some(ref sha) = expected_sha256 {
            if let Ok(computed) = compute_sha256(&dest) {
                if computed.eq_ignore_ascii_case(sha) {
                    let _ = window.emit("download_progress", DownloadProgress { filename: filename.clone(), downloaded: existing_size, total: Some(existing_size), percent: 100.0 });
                    return Ok(dest_str);
                }
            }
        }
    }

    let client = reqwest::Client::builder()
        .user_agent("re-text-studio/0.1.0")
        .build()
        .map_err(|e| format!("Failed to build http client: {}", e))?;

    let mut req = client.get(&url);
    if existing_size > 0 {
        req = req.header("Range", format!("bytes={}-", existing_size));
        eprintln!("Resuming download {} from {} bytes", filename, existing_size);
    }

    let resp = req.send().await.map_err(|e| format!("Download request failed: {}", e))?;
    let status = resp.status();
    // 206 Partial Content for resume, 200 for fresh
    if !(status.is_success() || status.as_u16() == 206) {
        return Err(format!("Download failed: HTTP {} for {}", status, url));
    }

    let total = resp.content_length().map(|len| len + existing_size);
    let mut downloaded = existing_size;
    let mut stream = resp.bytes_stream();

    // Open file: append if resuming, else create
    let mut file = if existing_size > 0 && status.as_u16() == 206 {
        tokio::fs::OpenOptions::new().append(true).open(&dest).await
    } else {
        // Fresh download: truncate
        if existing_size > 0 {
            let _ = tokio::fs::remove_file(&dest).await;
        }
        downloaded = 0;
        tokio::fs::File::create(&dest).await
    }
    .map_err(|e| format!("Failed to open dest file: {}", e))?;

    let mut hasher: Option<Sha256> = if expected_sha256.is_some() {
        let mut h = Sha256::new();
        if existing_size > 0 && status.as_u16() == 206 {
            if let Ok(data) = std::fs::read(&dest) {
                h.update(&data);
            }
        }
        Some(h)
    } else {
        None
    };

    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("Download stream error: {}", e))?;
        file.write_all(&bytes).await.map_err(|e| format!("Failed to write file: {}", e))?;
        if let Some(ref mut h) = hasher {
            h.update(&bytes);
        }
        downloaded += bytes.len() as u64;
        // Throttle emit to ~10Hz — cap at 100% (if resume miscalc or catalog vs actual)
        if last_emit.elapsed().as_millis() > 100 {
            let percent = if let Some(t) = total {
                if t > 0 { ((downloaded as f32 / t as f32) * 100.0).min(100.0) } else { 0.0 }
            } else { 0.0 };
            // If downloaded exceeds total (rare, e.g. total from Content-Length underestimated), fix total to downloaded
            let total_fix = if let Some(t) = total { if downloaded > t { Some(downloaded) } else { Some(t) } } else { None };
            let percent_fix = if let Some(t) = total_fix { if t > 0 { ((downloaded as f32 / t as f32) * 100.0).min(100.0) } else { percent } } else { percent };
            let _ = window.emit("download_progress", DownloadProgress { filename: filename.clone(), downloaded, total: total_fix, percent: percent_fix });
            last_emit = std::time::Instant::now();
        }
        // Check for cancel via file existence? For MVP, cancel is via dropping future (client will abort on window close)
        // We could check a global cancel flag, but for now just continue
    }
    file.flush().await.map_err(|e| format!("Failed to flush file: {}", e))?;
    drop(file);

    // Final progress 100%
    let _ = window.emit("download_progress", DownloadProgress { filename: filename.clone(), downloaded, total: Some(downloaded), percent: 100.0 });

    // SHA256 verify
    if let Some(expected) = expected_sha256 {
        if !expected.is_empty() {
            let computed = compute_sha256(&dest).map_err(|e| format!("Failed to compute SHA256: {}", e))?;
            if !computed.eq_ignore_ascii_case(&expected) {
                // Remove corrupted file?
                let _ = std::fs::remove_file(&dest);
                return Err(format!("SHA256 mismatch for {}: expected {} got {}", filename, expected, computed));
            }
            eprintln!("SHA256 verified for {}: {}", filename, computed);
        }
    }

    Ok(dest_str)
}

fn compute_sha256(path: &Path) -> Result<String, String> {
    use sha2::{Sha256, Digest};
    use std::io::Read;
    let mut file = std::fs::File::open(path).map_err(|e| format!("Failed to open for SHA: {}", e))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Read error for SHA: {}", e))?;
        if n == 0 { break; }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

#[tauri::command]
pub async fn cancel_download(filename: String, models_dir: String) -> Result<(), String> {
    // For MVP, cancel is handled by frontend aborting the invoke (Tauri will drop the future)
    // We also provide a way to delete partial file if needed
    let _ = filename;
    let _ = models_dir;
    Ok(())
}

#[tauri::command]
pub fn get_model_file_size(models_dir: String, filename: String) -> Result<u64, String> {
    let dir = Path::new(&models_dir);
    let fname = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&filename);
    let target = dir.join(fname);
    if !target.starts_with(dir) {
        return Err(format!("Invalid path: {}", target.display()));
    }
    let meta = std::fs::metadata(&target).map_err(|e| format!("File not found {}: {}", target.display(), e))?;
    Ok(meta.len())
}

#[tauri::command]
pub fn delete_model(models_dir: String, filename: String) -> Result<(), String> {
    let dir = Path::new(&models_dir);
    // Support both filename only and full path — extract filename if path contains separators
    let fname = Path::new(&filename)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&filename);
    let target = dir.join(fname);
    // Security: ensure target is inside models_dir (use Path::starts_with)
    if !target.starts_with(dir) {
        return Err(format!("Invalid delete path: {}", target.display()));
    }
    // Also check canonical if possible
    if let (Ok(canon_dir), Ok(canon_target)) = (dir.canonicalize(), target.canonicalize()) {
        if !canon_target.starts_with(canon_dir) {
            return Err(format!("Invalid delete path (canonical): {}", target.display()));
        }
    }
    if !target.exists() {
        return Err(format!("File not found: {}", target.display()));
    }
    // Ensure it's a .bin file
    if target.extension().and_then(|s| s.to_str()) != Some("bin") {
        return Err(format!("Can only delete .bin models: {}", target.display()));
    }
    std::fs::remove_file(&target).map_err(|e| format!("Failed to delete {}: {}", target.display(), e))?;
    eprintln!("deleted model {}", target.display());
    Ok(())
}


#[cfg(test)]
mod tests {
    use super::{distribute_slots, vad_regions};

    // Run against a locally annotated WAV and downloaded model when evaluating timing.
    #[test]
    #[ignore = "requires RETEXT_TEST_WAV and RETEXT_TEST_MODEL"]
    fn transcribe_timing_fixture() {
        let wav = std::env::var("RETEXT_TEST_WAV").unwrap();
        let model = std::env::var("RETEXT_TEST_MODEL").unwrap();
        let lang = std::env::var("RETEXT_TEST_LANGUAGE").unwrap_or_else(|_| "id".into());
        let result = super::transcribe_blocking(&wav, &model, Some(lang)).unwrap();
        assert!(!result.segments.is_empty());
        for cue in result.segments {
            assert!(cue.end > cue.start);
            eprintln!("cue {:.3}..{:.3} {}", cue.start, cue.end,
                cue.words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "));
            if let Some(last) = cue.words.last() {
                eprintln!("last word {:.3}..{:.3}",
                    last.start, last.end);
            }
        }
    }

    #[test]
    fn interpolated_words_start_at_activity_and_skip_pauses() {
        let mut energy = vec![0.0; 200];
        energy[50..75].fill(0.02);
        energy[120..145].fill(0.02);
        let regions = vad_regions(&energy, 0.01, 160, 16000.0, 0.0, 2.0);
        let slots = distribute_slots(2, &[1.0, 1.0], 0.0, 2.0, &regions);
        assert!((slots[0].0 - 0.50).abs() < 1e-9);
        assert!((slots[1].0 - 1.20).abs() < 1e-9);
        assert!(slots[0].1 < slots[1].0);
    }

    #[test]
    fn interpolation_stays_inside_short_segments() {
        let slots = distribute_slots(3, &[1.0; 3], 1.0, 1.03, &[]);
        assert!(slots.iter().all(|&(start, end)| start >= 1.0 && end <= 1.03 && end > start));
        assert!(slots.windows(2).all(|pair| pair[0].1 <= pair[1].0));
    }
}
