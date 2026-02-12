import { ElevenLabsClient } from "@/lib/elevenlabs/client";
import {
  buildWavHeader,
  computeBarFrameCount,
  computeFadeFrameCount,
  decodeMp3ToPcm,
  extractMiddle,
  prepareLoopPcm,
} from "@/lib/audio/pcm";

const SAMPLE_RATE = 44_100;
const CROSSFADE_MS = 40;
const OVER_GEN_BARS = 2;
const SKIP_INTRO_SEC = 1.0;
const MIN_MUSIC_LENGTH_MS = 3_000;

type GenerateSampleRequest = {
  mode?: "music" | "sfx";
  prompt: string;
  duration_bars?: number;
  music_length_ms?: number;
  duration_seconds?: number;
  one_shot?: boolean;
  bpm?: number;
  enhancement?: {
    suggested_bpm?: number;
  };
};

type ResolvedBpm = {
  value?: number;
  source?: "bpm" | "enhancement";
  mismatch: boolean;
};

function getPositiveNumber(value: number | undefined): number | undefined {
  if (value === undefined || value <= 0) {
    return undefined;
  }
  return value;
}

function resolveTargetBpm(payload: GenerateSampleRequest): ResolvedBpm {
  const requestedBpm = getPositiveNumber(payload.bpm);
  const enhancedBpm = getPositiveNumber(payload.enhancement?.suggested_bpm);
  const mismatch =
    requestedBpm !== undefined &&
    enhancedBpm !== undefined &&
    Math.abs(requestedBpm - enhancedBpm) > 1e-6;

  if (requestedBpm !== undefined) {
    return { value: requestedBpm, source: "bpm", mismatch };
  }
  if (enhancedBpm !== undefined) {
    return { value: enhancedBpm, source: "enhancement", mismatch: false };
  }

  return { mismatch: false };
}

function barDurationMs(bars: number, bpm: number): number {
  return bars * 4 * (60 / bpm) * 1000;
}

function barDurationFrames(bars: number, bpm: number): number {
  return computeBarFrameCount(bars, bpm, SAMPLE_RATE);
}

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    return jsonError("Missing ELEVENLABS_API_KEY", 500);
  }

  let payload: GenerateSampleRequest;
  try {
    payload = (await request.json()) as GenerateSampleRequest;
  } catch {
    return jsonError("Invalid JSON body", 400);
  }

  if (!payload.prompt?.trim()) {
    return jsonError("prompt is required", 400);
  }

  const mode = payload.mode ?? "music";
  const client = new ElevenLabsClient({ apiKey });

  if (mode === "sfx") {
    const sfxResponse = await client.generateSoundEffect({
      prompt: payload.prompt,
      duration_seconds: payload.duration_seconds,
    });

    if (!sfxResponse.ok) {
      const text = await sfxResponse.text();
      return jsonError(text || "SFX generation failed", sfxResponse.status);
    }

    const bytes: Buffer = Buffer.from(await sfxResponse.arrayBuffer());
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
      },
    });
  }

  const durationBars = payload.duration_bars;
  const targetBpm = resolveTargetBpm(payload);
  const suggestedBpm = targetBpm.value;
  const hasBarTiming =
    durationBars !== undefined &&
    durationBars > 0 &&
    suggestedBpm !== undefined;

  let requestLengthMs: number;
  if (hasBarTiming) {
    const extraBars = durationBars + OVER_GEN_BARS;
    const extraMs = barDurationMs(extraBars, suggestedBpm);
    const introMs = SKIP_INTRO_SEC * 1000;
    requestLengthMs = Math.max(MIN_MUSIC_LENGTH_MS, Math.ceil(extraMs + introMs));
  } else {
    requestLengthMs = Math.max(MIN_MUSIC_LENGTH_MS, payload.music_length_ms ?? MIN_MUSIC_LENGTH_MS);
  }

  const musicResponse = await client.generateMusic({
    prompt: payload.prompt,
    music_length_ms: requestLengthMs,
    output_format: "mp3_44100_128",
  });

  if (!musicResponse.ok) {
    const text = await musicResponse.text();
    return jsonError(text || "Music generation failed", musicResponse.status);
  }

  const mp3Buffer: Buffer = Buffer.from(await musicResponse.arrayBuffer());

  let pcmSource: Buffer;
  let numChannels: number;
  try {
    ({ pcm: pcmSource, numChannels } = decodeMp3ToPcm(mp3Buffer, SAMPLE_RATE));
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "MP3 decode failed";
    return jsonError(message, 502);
  }

  let processedPcm: Buffer = pcmSource;

  if (hasBarTiming) {
    const targetFrames = barDurationFrames(durationBars, suggestedBpm);
    const crossfadeFrames = payload.one_shot
      ? 0
      : computeFadeFrameCount(CROSSFADE_MS, SAMPLE_RATE);
    const extractFrames = targetFrames + crossfadeFrames;

    processedPcm = extractMiddle(
      processedPcm,
      numChannels,
      SAMPLE_RATE,
      extractFrames,
      SKIP_INTRO_SEC
    );

    processedPcm = prepareLoopPcm(processedPcm, {
      numChannels,
      sampleRate: SAMPLE_RATE,
      durationBars,
      bpm: suggestedBpm,
      crossfadeMs: payload.one_shot ? 0 : CROSSFADE_MS,
      preserveBarLength: true,
    });
  }

  const wavHeader = buildWavHeader(
    processedPcm.byteLength,
    numChannels,
    SAMPLE_RATE
  );
  const wavBytes = Buffer.concat([wavHeader, processedPcm]);
  const headers = new Headers({
    "Content-Type": "audio/wav",
    "Cache-Control": "no-store",
  });

  if (hasBarTiming) {
    const targetDurationSec = barDurationMs(durationBars, suggestedBpm) / 1000;
    headers.set("X-Loop-Target-BPM", String(suggestedBpm));
    headers.set("X-Loop-Target-Bars", String(durationBars));
    headers.set("X-Loop-Target-Duration-Seconds", targetDurationSec.toFixed(6));
    headers.set("X-Loop-BPM-Source", targetBpm.source ?? "unknown");
    if (targetBpm.mismatch) {
      headers.set("X-Loop-BPM-Mismatch", "true");
    }
  }

  return new Response(new Uint8Array(wavBytes), {
    status: 200,
    headers,
  });
}
