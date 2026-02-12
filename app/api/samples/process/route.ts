import {
  buildWavHeader,
  parseWavPcm,
  prepareLoopPcm,
} from "@/lib/audio/pcm";

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (contentLength > MAX_UPLOAD_BYTES) {
    return jsonError(
      `Upload too large (${Math.round(contentLength / 1024 / 1024)}MB). Maximum is 50MB.`,
      413
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError("Expected multipart/form-data", 400);
  }

  const file = formData.get("file");
  if (!(file instanceof Blob)) {
    return jsonError("file field is required", 400);
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return jsonError(
      `File too large (${Math.round(file.size / 1024 / 1024)}MB). Maximum is 50MB.`,
      413
    );
  }

  const bpmStr = formData.get("bpm");
  const barsStr = formData.get("duration_bars");
  const fadeMsStr = formData.get("fade_ms");

  const bpm = Number(bpmStr);
  const bars = Number(barsStr);
  const fadeMs = Number(fadeMsStr);

  if (!Number.isFinite(bpm) || bpm <= 0) {
    return jsonError("bpm must be a positive number", 400);
  }
  if (!Number.isFinite(bars) || bars <= 0) {
    return jsonError("duration_bars must be a positive number", 400);
  }
  if (!Number.isFinite(fadeMs) || fadeMs < 0) {
    return jsonError("fade_ms must be a non-negative number", 400);
  }

  const wavBuffer: Buffer = Buffer.from(await file.arrayBuffer());

  let parsed: ReturnType<typeof parseWavPcm>;
  try {
    parsed = parseWavPcm(wavBuffer);
  } catch (err) {
    return jsonError(
      err instanceof Error ? err.message : "Invalid WAV file",
      400
    );
  }

  const { numChannels, sampleRate } = parsed;
  const pcm = prepareLoopPcm(parsed.pcm, {
    numChannels,
    sampleRate,
    durationBars: bars,
    bpm,
    crossfadeMs: fadeMs,
    preserveBarLength: true,
  });

  const header = buildWavHeader(pcm.byteLength, numChannels, sampleRate);
  const output = Buffer.concat([header, pcm]);

  return new Response(new Uint8Array(output), {
    status: 200,
    headers: {
      "Content-Type": "audio/wav",
      "Cache-Control": "no-store",
    },
  });
}
