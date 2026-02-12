"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type Mode = "music" | "sfx";

type FormState = {
  mode: Mode;
  prompt: string;
  durationBars: string;
  bpm: string;
  oneShot: boolean;
  durationSeconds: string;
};

type GenerationTimingMeta = {
  bpm: number;
  bars: number;
  durationSeconds: number;
  bpmSource: "bpm" | "enhancement" | "unknown";
  bpmMismatch: boolean;
};

const INITIAL_STATE: FormState = {
  mode: "music",
  prompt: "uplifting house groove",
  durationBars: "4",
  bpm: "110",
  oneShot: false,
  durationSeconds: "2",
};

const SAMPLE_RATE = 44_100;
const BYTES_PER_SAMPLE = 2;
const MIN_MUSIC_LENGTH_MS = 3_000;
const OVER_GEN_BARS = 2;
const SKIP_INTRO_SEC = 1.0;
const CROSSFADE_MS = 40;

function parsePositiveNumber(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getFormatFromContentType(contentType: string | null): {
  extension: "wav" | "mp3";
  mimeType: string;
} {
  if (contentType?.toLowerCase().includes("audio/wav")) {
    return { extension: "wav", mimeType: "audio/wav" };
  }
  return { extension: "mp3", mimeType: "audio/mpeg" };
}

function computeBarDurationMs(bars: number, bpm: number): number {
  return bars * 4 * (60 / bpm) * 1000;
}

function computeBarDurationSamples(bars: number, bpm: number): number {
  return Math.round(bars * 4 * (60 / bpm) * SAMPLE_RATE);
}

function computeFadeSamples(fadeMs: number): number {
  return Math.round((SAMPLE_RATE * fadeMs) / 1000);
}

function computePreCrossfadeSamples(targetSamples: number, fadeSamples: number): number {
  return targetSamples + Math.max(0, fadeSamples);
}

const inputCls =
  "w-full rounded-md border border-zinc-300 dark:border-zinc-700 bg-transparent px-3 py-2 text-sm outline-none focus:border-zinc-500 dark:focus:border-zinc-400";
const labelCls = "block text-sm font-medium text-foreground";
const cardCls =
  "rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-4 shadow-sm";
const wellCls =
  "rounded-md bg-zinc-100 dark:bg-zinc-800/60 border border-zinc-200 dark:border-zinc-700/50 px-3 py-2.5 font-mono text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400";
const btnCls =
  "inline-flex items-center rounded-md bg-zinc-900 dark:bg-zinc-100 px-4 py-2 text-sm font-medium text-white dark:text-zinc-900 disabled:opacity-60";

export default function SampleGenerator() {
  const [form, setForm] = useState<FormState>(INITIAL_STATE);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [generationMeta, setGenerationMeta] = useState<GenerationTimingMeta | null>(
    null
  );

  const [isProcessing, setIsProcessing] = useState(false);
  const [processError, setProcessError] = useState<string | null>(null);
  const [originalUrl, setOriginalUrl] = useState<string | null>(null);
  const [processedUrl, setProcessedUrl] = useState<string | null>(null);
  const [processBpm, setProcessBpm] = useState("110");
  const [processBars, setProcessBars] = useState("4");
  const [processFadeMs, setProcessFadeMs] = useState("40");

  const originalRef = useRef<HTMLAudioElement>(null);
  const processedRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  useEffect(() => {
    return () => {
      if (originalUrl) URL.revokeObjectURL(originalUrl);
      if (processedUrl) URL.revokeObjectURL(processedUrl);
    };
  }, [originalUrl, processedUrl]);

  const bars = parsePositiveNumber(form.durationBars);
  const bpm = parsePositiveNumber(form.bpm);
  const hasBarTiming = bars !== undefined && bpm !== undefined;

  const overGenMs = useMemo(() => {
    if (!hasBarTiming) return 0;
    const extraBars = bars + OVER_GEN_BARS;
    const extraMs = computeBarDurationMs(extraBars, bpm);
    const introMs = SKIP_INTRO_SEC * 1000;
    return Math.ceil(extraMs + introMs);
  }, [hasBarTiming, bars, bpm]);

  const computedMusicLengthMs = useMemo(() => {
    if (!hasBarTiming) return MIN_MUSIC_LENGTH_MS;
    return Math.max(MIN_MUSIC_LENGTH_MS, overGenMs);
  }, [hasBarTiming, overGenMs]);

  const samplePayload = useMemo(() => {
    if (form.mode === "music") {
      return {
        mode: "music" as const,
        prompt: form.prompt,
        music_length_ms: computedMusicLengthMs,
        duration_bars: bars,
        bpm,
        one_shot: form.oneShot,
      };
    }
    return {
      mode: "sfx" as const,
      prompt: form.prompt,
      duration_seconds: parsePositiveNumber(form.durationSeconds),
    };
  }, [form, computedMusicLengthMs, bars, bpm]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/samples/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(samplePayload),
      });

      if (!response.ok) {
        setGenerationMeta(null);
        const json = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        setError(json?.error ?? `Request failed with ${response.status}`);
        return;
      }

      const contentType = response.headers.get("Content-Type");
      const format = getFormatFromContentType(contentType);
      const targetBpm = Number(response.headers.get("X-Loop-Target-BPM"));
      const targetBars = Number(response.headers.get("X-Loop-Target-Bars"));
      const targetDurationSeconds = Number(
        response.headers.get("X-Loop-Target-Duration-Seconds")
      );
      const bpmSourceHeader =
        response.headers.get("X-Loop-BPM-Source") ?? "unknown";
      const bpmSource: GenerationTimingMeta["bpmSource"] =
        bpmSourceHeader === "bpm" || bpmSourceHeader === "enhancement"
          ? bpmSourceHeader
          : "unknown";
      const bpmMismatch = response.headers.get("X-Loop-BPM-Mismatch") === "true";

      if (
        Number.isFinite(targetBpm) &&
        Number.isFinite(targetBars) &&
        Number.isFinite(targetDurationSeconds)
      ) {
        setGenerationMeta({
          bpm: targetBpm,
          bars: targetBars,
          durationSeconds: targetDurationSeconds,
          bpmSource,
          bpmMismatch,
        });
      } else {
        setGenerationMeta(null);
      }

      const blob = await response.blob();
      const file = new File([blob], `generated-sample.${format.extension}`, {
        type: format.mimeType,
      });
      const nextUrl = URL.createObjectURL(file);

      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setFileName(file.name);
    } catch (caught) {
      setGenerationMeta(null);
      setError(caught instanceof Error ? caught.message : "Unexpected error");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleProcess() {
    setIsProcessing(true);
    setProcessError(null);

    try {
      const fileRes = await fetch("/audio-file.wav");
      if (!fileRes.ok) {
        setProcessError("Could not load /audio-file.wav from public folder");
        return;
      }
      const fileBlob = await fileRes.blob();

      const formData = new FormData();
      formData.append("file", fileBlob, "audio-file.wav");
      formData.append("bpm", processBpm);
      formData.append("duration_bars", processBars);
      formData.append("fade_ms", processFadeMs);

      const response = await fetch("/api/samples/process", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        const json = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        setProcessError(
          json?.error ?? `Processing failed with ${response.status}`
        );
        return;
      }

      const processedBlob = await response.blob();

      const origUrl = URL.createObjectURL(fileBlob);
      const procUrl = URL.createObjectURL(
        new File([processedBlob], "processed.wav", { type: "audio/wav" })
      );

      setOriginalUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return origUrl;
      });
      setProcessedUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return procUrl;
      });
    } catch (caught) {
      setProcessError(
        caught instanceof Error ? caught.message : "Unexpected error"
      );
    } finally {
      setIsProcessing(false);
    }
  }

  const pBars = parsePositiveNumber(processBars);
  const pBpm = parsePositiveNumber(processBpm);
  const pFadeMs = parsePositiveNumber(processFadeMs) ?? 0;
  const hasProcessTiming = pBars !== undefined && pBpm !== undefined;
  const generationTargetSamples = hasBarTiming
    ? computeBarDurationSamples(bars, bpm)
    : 0;
  const generationFadeSamples = form.oneShot ? 0 : computeFadeSamples(CROSSFADE_MS);
  const generationPreCrossfadeSamples = computePreCrossfadeSamples(
    generationTargetSamples,
    generationFadeSamples
  );
  const processTargetSamples = hasProcessTiming
    ? computeBarDurationSamples(pBars, pBpm)
    : 0;
  const processFadeSamples = pFadeMs > 0 ? computeFadeSamples(pFadeMs) : 0;
  const processPreCrossfadeSamples = computePreCrossfadeSamples(
    processTargetSamples,
    processFadeSamples
  );

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:px-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          Audio Sample Generator
        </h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Generate music loops or SFX via ElevenLabs, or process a local file to
          test the trim + crossfade pipeline.
        </p>
      </header>

      <form onSubmit={handleSubmit} className={`space-y-5 ${cardCls}`}>
        <h2 className="text-sm font-semibold text-foreground">
          Generate from ElevenLabs
        </h2>

        <div className="space-y-2">
          <label htmlFor="prompt" className={labelCls}>
            Prompt
          </label>
          <input
            id="prompt"
            value={form.prompt}
            onChange={(e) =>
              setForm((p) => ({ ...p, prompt: e.target.value }))
            }
            className={inputCls}
            placeholder="Describe the sound..."
            required
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor="mode" className={labelCls}>
              Mode
            </label>
            <select
              id="mode"
              value={form.mode}
              onChange={(e) =>
                setForm((p) => ({ ...p, mode: e.target.value as Mode }))
              }
              className={inputCls}
            >
              <option value="music">Music</option>
              <option value="sfx">SFX</option>
            </select>
          </div>

          {form.mode === "sfx" && (
            <div className="space-y-2">
              <label htmlFor="durationSeconds" className={labelCls}>
                Duration (seconds)
              </label>
              <input
                id="durationSeconds"
                type="number"
                min={0}
                step={0.1}
                value={form.durationSeconds}
                onChange={(e) =>
                  setForm((p) => ({ ...p, durationSeconds: e.target.value }))
                }
                className={inputCls}
              />
            </div>
          )}
        </div>

        {form.mode === "music" && (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-2">
                <label htmlFor="durationBars" className={labelCls}>
                  Bars
                </label>
                <input
                  id="durationBars"
                  type="number"
                  min={1}
                  value={form.durationBars}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, durationBars: e.target.value }))
                  }
                  className={inputCls}
                />
              </div>
              <div className="space-y-2">
                <label htmlFor="bpm" className={labelCls}>
                  BPM
                </label>
                <input
                  id="bpm"
                  type="number"
                  min={1}
                  value={form.bpm}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, bpm: e.target.value }))
                  }
                  className={inputCls}
                />
              </div>
              <label className="mt-7 inline-flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={form.oneShot}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, oneShot: e.target.checked }))
                  }
                />
                One-shot
              </label>
            </div>

            {hasBarTiming && (
              <div className={wellCls}>
                <p className="font-semibold text-zinc-500 dark:text-zinc-300 mb-1.5">
                  Pipeline for this request
                </p>

                <p>
                  1. Over-generate:{" "}
                  <span className="text-foreground font-medium">
                    {computedMusicLengthMs}ms
                  </span>{" "}
                  as MP3 (mp3_44100_128) → decode via ffmpeg → PCM (16-bit S16LE,
                  44.1kHz stereo)
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {`   request = (${bars}+${OVER_GEN_BARS}) bars * 4 * (60/${bpm}) * 1000 + ${SKIP_INTRO_SEC}s intro`}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500">
                  {`   = ${overGenMs}ms`}
                  {computedMusicLengthMs === MIN_MUSIC_LENGTH_MS &&
                    ` (clamped to ${MIN_MUSIC_LENGTH_MS}ms min)`}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {"   why: model fades in/out naturally. extra audio lets us"}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500">
                  {"   skip the intro ramp and tail fade, extract the stable middle"}
                </p>

                <p className="mt-2">
                  2. Extract middle: skip first{" "}
                  <span className="text-foreground font-medium">
                    {SKIP_INTRO_SEC}s
                  </span>{" "}
                  ({Math.round(SKIP_INTRO_SEC * SAMPLE_RATE).toLocaleString()}{" "}
                  frames), take next{" "}
                  <span className="text-foreground font-medium">
                    {generationPreCrossfadeSamples.toLocaleString()}{" "}
                    frames
                  </span>
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {`   target = ${bars} * 4 * (60/${bpm}) * ${SAMPLE_RATE} = ${generationTargetSamples} frames = ${(computeBarDurationMs(bars, bpm) / 1000).toFixed(3)}s`}
                </p>
                {!form.oneShot ? (
                  <p className="text-zinc-400 dark:text-zinc-500">
                    {`   extract = target + fade = ${generationTargetSamples} + ${generationFadeSamples} = ${generationPreCrossfadeSamples}`}
                  </p>
                ) : null}

                {!form.oneShot ? (
                  <>
                    <p className="mt-2">
                      3. Reserve{" "}
                      <span className="text-foreground font-medium">
                        {generationPreCrossfadeSamples.toLocaleString()}{" "}
                        frames
                      </span>{" "}
                      before crossfade so final loop length stays bar-accurate
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                      {`   pre = target + fade = ${generationTargetSamples} + ${generationFadeSamples}`}
                    </p>
                    <p className="mt-2">
                      4. Crossfade: fold last{" "}
                      <span className="text-foreground font-medium">
                        {CROSSFADE_MS}ms
                      </span>{" "}
                      ({generationFadeSamples} frames) onto the head
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                      {`   N = ${generationFadeSamples}, for i in [0..N):`}
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500">
                      {"     t = i / (N-1)"}
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500">
                      {"     out[i] = head[i] * sqrt(1-t) + tail[i] * sqrt(t)"}
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                      {"   at i=0: t=0, out = head*1 + tail*0  (pure head)"}
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500">
                      {`   at i=${generationFadeSamples - 1}: t=1, out = head*0 + tail*1  (pure tail)`}
                    </p>
                    <p className="text-zinc-400 dark:text-zinc-500 mt-1">
                      {`   final = ${generationPreCrossfadeSamples} - ${generationFadeSamples} = ${generationTargetSamples.toLocaleString()} frames`}
                    </p>
                  </>
                ) : (
                  <p className="mt-2">
                    3.{" "}
                    <span className="text-zinc-400">
                      Crossfade skipped (one-shot)
                    </span>
                  </p>
                )}

                <p className="mt-2">
                  {!form.oneShot ? "5." : "4."} Wrap in 44-byte WAV header, return{" "}
                  <span className="text-foreground font-medium">audio/wav</span>
                </p>
              </div>
            )}

            {!hasBarTiming && (
              <div className={wellCls}>
                <p className="font-semibold text-zinc-500 dark:text-zinc-300 mb-1.5">
                  Auto duration mode
                </p>
                <p>
                  Set both bars and BPM to enable bar-aligned trim + crossfade.
                </p>
                <p className="mt-1">
                  Without them, ElevenLabs returns ~3s of audio (API minimum),
                  wrapped as WAV with no trimming or crossfade applied.
                </p>
              </div>
            )}
          </>
        )}



        <button type="submit" disabled={isLoading} className={btnCls}>
          {isLoading ? "Generating..." : "Generate"}
        </button>

        {error ? <p className="text-sm text-red-500">{error}</p> : null}
      </form>

      <section className={`space-y-3 ${cardCls}`}>
        <h2 className="text-sm font-semibold text-foreground">
          Generated Preview
        </h2>
        {audioUrl ? (
          <>
            <audio controls src={audioUrl} loop className="w-full" />
            {generationMeta ? (
              <div className={wellCls}>
                <p>
                  Target loop:{" "}
                  <span className="text-foreground font-medium">
                    {generationMeta.bars} bars @ {generationMeta.bpm} BPM
                  </span>{" "}
                  ({generationMeta.durationSeconds.toFixed(3)}s)
                </p>
                <p className="text-zinc-400 dark:text-zinc-500">
                  {`BPM source: ${generationMeta.bpmSource}`}
                  {generationMeta.bpmMismatch
                    ? " (enhancement BPM differed; request BPM was used)"
                    : ""}
                </p>
              </div>
            ) : null}
            {fileName ? (
              <a
                href={audioUrl}
                download={fileName}
                className="text-sm font-medium text-foreground underline"
              >
                Download {fileName}
              </a>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Generate a sample to preview audio here.
          </p>
        )}
      </section>

      <section className={`space-y-4 ${cardCls}`}>
        <div className="space-y-1">
          <h2 className="text-sm font-semibold text-foreground">
            A/B Test: Trim + Crossfade
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Processes{" "}
            <code className="font-mono text-foreground">public/audio-file.wav</code>{" "}
            through the same pipeline used for generated loops. No API key
            needed. Set the BPM and bars you want to trim to, then compare both
            players on loop.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <label htmlFor="processBpm" className={labelCls}>
              BPM
            </label>
            <input
              id="processBpm"
              type="number"
              min={1}
              value={processBpm}
              onChange={(e) => setProcessBpm(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="processBars" className={labelCls}>
              Bars
            </label>
            <input
              id="processBars"
              type="number"
              min={1}
              value={processBars}
              onChange={(e) => setProcessBars(e.target.value)}
              className={inputCls}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="processFadeMs" className={labelCls}>
              Crossfade (ms)
            </label>
            <input
              id="processFadeMs"
              type="number"
              min={0}
              max={200}
              value={processFadeMs}
              onChange={(e) => setProcessFadeMs(e.target.value)}
              className={inputCls}
            />
          </div>
        </div>

        {hasProcessTiming && (
          <div className={wellCls}>
            <p className="font-semibold text-zinc-500 dark:text-zinc-300 mb-1.5">
              What will happen to audio-file.wav
            </p>
            <p>
              1. Parse WAV header, extract raw PCM ({SAMPLE_RATE}Hz, 16-bit
              signed LE)
            </p>
            <p className="mt-1.5">
              2. Trim to{" "}
              <span className="text-foreground font-medium">
                {pBars} bars * 4 beats * (60/{pBpm}) * {SAMPLE_RATE} ={" "}
                {processTargetSamples.toLocaleString()}{" "}
                samples
              </span>{" "}
              ={" "}
              <span className="text-foreground font-medium">
                {(computeBarDurationMs(pBars, pBpm) / 1000).toFixed(3)}s
              </span>
            </p>
            <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
              {"   truncate PCM buffer to "}
              {(
                processTargetSamples *
                BYTES_PER_SAMPLE
              ).toLocaleString()}{" "}
              bytes (mono) or{" "}
              {(
                processTargetSamples *
                BYTES_PER_SAMPLE *
                2
              ).toLocaleString()}{" "}
              bytes (stereo)
            </p>
            {pFadeMs > 0 ? (
              <>
                <p className="mt-1.5">
                  3. Keep{" "}
                  <span className="text-foreground font-medium">
                    {processPreCrossfadeSamples.toLocaleString()}{" "}
                    frames
                  </span>{" "}
                  before crossfade so the final file is still exactly{" "}
                  <span className="text-foreground font-medium">
                    {processTargetSamples.toLocaleString()} frames
                  </span>
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {`   pre = target + fade = ${processTargetSamples} + ${processFadeSamples}`}
                </p>
                <p className="mt-1.5">
                  4. Fold last{" "}
                  <span className="text-foreground font-medium">
                    {pFadeMs}ms
                  </span>{" "}
                  ({processFadeSamples} frames) onto the head
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {`   N = ${processFadeSamples}, for i in [0..N):`}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500">
                  {"     t = i / (N-1)"}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500">
                  {"     out[i] = head[i] * sqrt(1-t) + tail[i] * sqrt(t)"}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {"   i=0: pure head | i=N-1: pure tail"}
                </p>
                <p className="text-zinc-400 dark:text-zinc-500 mt-0.5">
                  {`   final = ${processPreCrossfadeSamples} - ${processFadeSamples} = ${processTargetSamples.toLocaleString()} frames`}
                </p>
              </>
            ) : (
              <p className="mt-1.5">
                3.{" "}
                <span className="text-zinc-400">
                  Crossfade disabled (0ms)
                </span>
              </p>
            )}
            <p className="mt-1.5">
              {pFadeMs > 0 ? "5." : "4."} Re-wrap in WAV header and return
            </p>
            <p className="mt-2 text-zinc-400 dark:text-zinc-500 border-t border-zinc-200 dark:border-zinc-700/50 pt-2">
              Play both on loop. The original will click/pop at the loop
              boundary. The processed version should be seamless.
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={handleProcess}
          disabled={isProcessing}
          className={btnCls}
        >
          {isProcessing ? "Processing..." : "Process audio-file.wav"}
        </button>

        {processError ? (
          <p className="text-sm text-red-500">{processError}</p>
        ) : null}

        {originalUrl && processedUrl ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Original (looped)
              </h3>
              <audio
                ref={originalRef}
                controls
                src={originalUrl}
                loop
                className="w-full"
              />
              <p className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                Raw audio-file.wav, no processing. Listen for click at loop
                point.
              </p>
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                Processed (looped)
              </h3>
              <audio
                ref={processedRef}
                controls
                src={processedUrl}
                loop
                className="w-full"
              />
              <p className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500">
                Trimmed to bar boundary + crossfade applied. Loop should be
                seamless.
              </p>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}
