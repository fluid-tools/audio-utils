import { execFileSync } from "node:child_process";

const BYTES_PER_SAMPLE = 2;
const BEATS_PER_BAR = 4;

function bytesPerFrame(numChannels: number): number {
  return numChannels * BYTES_PER_SAMPLE;
}

function totalFrames(pcm: Buffer, numChannels: number): number {
  return Math.floor(pcm.length / bytesPerFrame(numChannels));
}

function applyCrossfadeFrames(
  pcm: Buffer,
  numChannels: number,
  requestedFadeFrames: number
): Buffer {
  const frameWidth = bytesPerFrame(numChannels);
  const frameCount = totalFrames(pcm, numChannels);
  const fadeFrames = Math.min(requestedFadeFrames, Math.floor(frameCount / 2));

  if (fadeFrames < 2 || frameCount <= fadeFrames) {
    return pcm;
  }

  const outFrames = frameCount - fadeFrames;
  const mixed = Buffer.from(pcm.subarray(0, outFrames * frameWidth));

  for (let frame = 0; frame < fadeFrames; frame += 1) {
    const t = frame / (fadeFrames - 1);
    const startGain = Math.sqrt(1 - t);
    const tailGain = Math.sqrt(t);

    for (let channel = 0; channel < numChannels; channel += 1) {
      const headOffset = (frame * numChannels + channel) * BYTES_PER_SAMPLE;
      const tailFrame = frameCount - fadeFrames + frame;
      const tailOffset = (tailFrame * numChannels + channel) * BYTES_PER_SAMPLE;

      const headSample = pcm.readInt16LE(headOffset);
      const tailSample = pcm.readInt16LE(tailOffset);
      const blended = Math.round(headSample * startGain + tailSample * tailGain);
      const clamped = Math.max(-32768, Math.min(32767, blended));

      mixed.writeInt16LE(clamped, headOffset);
    }
  }

  return mixed;
}

export function buildWavHeader(
  dataSize: number,
  numChannels: number,
  sampleRate: number
): Buffer {
  const byteRate = sampleRate * numChannels * BYTES_PER_SAMPLE;
  const blockAlign = numChannels * BYTES_PER_SAMPLE;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BYTES_PER_SAMPLE * 8, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  return header;
}

export function applyCrossfade(
  pcm: Buffer,
  numChannels: number,
  sampleRate: number,
  fadeMs: number
): Buffer {
  const fadeFrames = computeFadeFrameCount(fadeMs, sampleRate);
  return applyCrossfadeFrames(pcm, numChannels, fadeFrames);
}

export function extractMiddle(
  pcm: Buffer,
  numChannels: number,
  sampleRate: number,
  targetFrames: number,
  skipSec: number
): Buffer {
  const frameWidth = bytesPerFrame(numChannels);
  const frameCount = totalFrames(pcm, numChannels);
  const skipFrames = Math.round(skipSec * sampleRate);

  if (skipFrames + targetFrames > frameCount) {
    return pcm;
  }

  const startByte = skipFrames * frameWidth;
  const endByte = startByte + targetFrames * frameWidth;

  return Buffer.from(pcm.subarray(startByte, endByte));
}

export function computeBarFrameCount(
  durationBars: number,
  bpm: number,
  sampleRate: number
): number {
  if (
    !Number.isFinite(durationBars) ||
    durationBars <= 0 ||
    !Number.isFinite(bpm) ||
    bpm <= 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0
  ) {
    return 0;
  }

  return Math.round(durationBars * BEATS_PER_BAR * (60 / bpm) * sampleRate);
}

export function computeFadeFrameCount(
  fadeMs: number,
  sampleRate: number
): number {
  if (
    !Number.isFinite(fadeMs) ||
    fadeMs <= 0 ||
    !Number.isFinite(sampleRate) ||
    sampleRate <= 0
  ) {
    return 0;
  }

  return Math.round((sampleRate * fadeMs) / 1000);
}

export function trimToFrameCount(
  pcm: Buffer,
  numChannels: number,
  targetFrames: number
): Buffer {
  const safeTargetFrames = Math.max(0, Math.floor(targetFrames));
  const targetByteLength = safeTargetFrames * bytesPerFrame(numChannels);

  if (targetByteLength > 0 && targetByteLength < pcm.byteLength) {
    return Buffer.from(pcm.subarray(0, targetByteLength));
  }

  return pcm;
}

export function trimToBarLength(
  pcm: Buffer,
  numChannels: number,
  sampleRate: number,
  durationBars: number,
  bpm: number
): Buffer {
  const targetFrames = computeBarFrameCount(durationBars, bpm, sampleRate);
  return trimToFrameCount(pcm, numChannels, targetFrames);
}

export interface PrepareLoopPcmOptions {
  numChannels: number;
  sampleRate: number;
  durationBars: number;
  bpm: number;
  crossfadeMs: number;
  preserveBarLength?: boolean;
}

/**
 * Prepare a loopable segment at bar length.
 * - If crossfade is enabled and preserveBarLength=true, we take (bar + fade)
 *   frames so the fold-down returns exactly one bar.
 * - If crossfade is disabled (or too short), this is a straight trim to bar size.
 */
export function prepareLoopPcm(
  pcm: Buffer,
  options: PrepareLoopPcmOptions
): Buffer {
  const targetFrames = computeBarFrameCount(
    options.durationBars,
    options.bpm,
    options.sampleRate
  );
  if (targetFrames <= 0) {
    return pcm;
  }

  const requestedFadeFrames = computeFadeFrameCount(
    options.crossfadeMs,
    options.sampleRate
  );
  if (requestedFadeFrames < 2) {
    return trimToFrameCount(pcm, options.numChannels, targetFrames);
  }

  const preserveBarLength = options.preserveBarLength ?? true;
  const preCrossfadeFrames = preserveBarLength
    ? targetFrames + requestedFadeFrames
    : targetFrames;

  const trimmed = trimToFrameCount(pcm, options.numChannels, preCrossfadeFrames);
  const faded = applyCrossfadeFrames(
    trimmed,
    options.numChannels,
    requestedFadeFrames
  );

  // Idempotent when lengths already match. Keeps behavior stable on short inputs.
  return trimToFrameCount(faded, options.numChannels, targetFrames);
}


export function parseWavPcm(wavBuffer: Buffer): {
  pcm: Buffer;
  numChannels: number;
  sampleRate: number;
} {
  if (wavBuffer.length < 12) {
    throw new Error("Not a valid WAV file (too short)");
  }

  const riff = wavBuffer.toString("ascii", 0, 4);
  const wave = wavBuffer.toString("ascii", 8, 12);
  if (riff !== "RIFF" || wave !== "WAVE") {
    throw new Error("Not a valid WAV file (missing RIFF/WAVE header)");
  }

  let numChannels: number | undefined;
  let sampleRate: number | undefined;
  let pcm: Buffer | undefined;

  // Walk RIFF sub-chunks starting after the 12-byte RIFF header.
  let offset = 12;
  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt ") {
      if (chunkSize < 16 || chunkDataStart + 16 > wavBuffer.length) {
        throw new Error("Not a valid WAV file (fmt chunk too small)");
      }
      // Offsets relative to fmt chunk data:
      //  0: audioFormat (2), 2: numChannels (2), 4: sampleRate (4),
      //  8: byteRate (4), 12: blockAlign (2), 14: bitsPerSample (2)
      numChannels = wavBuffer.readUInt16LE(chunkDataStart + 2);
      sampleRate = wavBuffer.readUInt32LE(chunkDataStart + 4);
      const bitsPerSample = wavBuffer.readUInt16LE(chunkDataStart + 14);
      if (bitsPerSample !== 16) {
        throw new Error(
          `Unsupported bits per sample: ${bitsPerSample} (only 16-bit PCM supported)`
        );
      }
    }

    if (chunkId === "data") {
      const dataEnd = Math.min(chunkDataStart + chunkSize, wavBuffer.length);
      pcm = Buffer.from(wavBuffer.subarray(chunkDataStart, dataEnd));
    }

    if (numChannels !== undefined && pcm !== undefined) {
      break;
    }

    // RIFF spec: odd-size chunks are padded to even boundary
    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkDataStart + paddedSize;
  }

  if (numChannels === undefined || sampleRate === undefined) {
    throw new Error("Not a valid WAV file (missing fmt chunk)");
  }
  if (pcm === undefined) {
    throw new Error("Not a valid WAV file (missing data chunk)");
  }

  return { pcm, numChannels, sampleRate };
}

/**
 * Decode an MP3 buffer to raw 16-bit signed LE PCM at the given sample rate
 * using the system ffmpeg binary. Returns { pcm, numChannels, sampleRate }.
 *
 * Throws a descriptive error when ffmpeg is missing or the decode fails.
 */
export function decodeMp3ToPcm(
  mp3: Buffer,
  targetSampleRate = 44_100
): { pcm: Buffer; numChannels: number; sampleRate: number } {
  const MAX_DECODE_BUFFER = 100 * 1024 * 1024;

  let raw: Buffer;
  try {
    // stdin pipe:0 → ffmpeg → stdout pipe:1 as raw s16le PCM.
    // -ac 2 forces stereo so channel count is deterministic.
    raw = execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel", "error",
      "-i", "pipe:0",
      "-f", "s16le",
      "-acodec", "pcm_s16le",
      "-ar", String(targetSampleRate),
      "-ac", "2",
      "pipe:1",
    ], {
      input: mp3,
      maxBuffer: MAX_DECODE_BUFFER,
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (err: unknown) {
    const errObj =
      err !== null && typeof err === "object" ? err : undefined;

    if (
      errObj !== undefined &&
      "code" in errObj &&
      errObj.code === "ENOENT"
    ) {
      throw new Error(
        "ffmpeg is not installed or not on PATH. " +
          "Install ffmpeg (https://ffmpeg.org) and ensure it is accessible."
      );
    }

    let stderr = "";
    if (errObj !== undefined && "stderr" in errObj) {
      stderr = Buffer.isBuffer(errObj.stderr)
        ? errObj.stderr.toString("utf-8").trim()
        : String(errObj.stderr);
    }

    throw new Error(
      `ffmpeg MP3 decode failed${stderr ? `: ${stderr}` : ""}`
    );
  }

  if (raw.length === 0) {
    throw new Error("ffmpeg produced no output — input may not be a valid MP3");
  }

  return {
    pcm: Buffer.from(raw),
    numChannels: 2,
    sampleRate: targetSampleRate,
  };
}
