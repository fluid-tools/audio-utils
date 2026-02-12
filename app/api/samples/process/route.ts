import {
  applyCrossfade,
  buildWavHeader,
  parseWavPcm,
  trimToBarLength,
} from "@/lib/audio/pcm";

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status });
}

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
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
  let pcm = parsed.pcm;

  pcm = trimToBarLength(pcm, numChannels, sampleRate, bars, bpm);

  if (fadeMs > 0) {
    pcm = applyCrossfade(pcm, numChannels, sampleRate, fadeMs);
  }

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
