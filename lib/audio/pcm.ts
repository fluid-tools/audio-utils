import { execFileSync } from "node:child_process";

const BYTES_PER_SAMPLE = 2;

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
  const bytesPerFrame = numChannels * BYTES_PER_SAMPLE;
  const totalFrames = Math.floor(pcm.length / bytesPerFrame);
  const fadeFramesRaw = Math.round((sampleRate * fadeMs) / 1000);
  const fadeFrames = Math.min(fadeFramesRaw, Math.floor(totalFrames / 2));

  if (fadeFrames < 2 || totalFrames <= fadeFrames) {
    return pcm;
  }

  const outFrames = totalFrames - fadeFrames;
  const mixed = Buffer.from(pcm.subarray(0, outFrames * bytesPerFrame));

  for (let frame = 0; frame < fadeFrames; frame += 1) {
    const t = frame / (fadeFrames - 1);

    const startGain = Math.sqrt(1 - t);
    const tailGain = Math.sqrt(t);

    for (let channel = 0; channel < numChannels; channel += 1) {
      const headOffset = (frame * numChannels + channel) * BYTES_PER_SAMPLE;
      const tailFrame = totalFrames - fadeFrames + frame;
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

export function extractMiddle(
  pcm: Buffer,
  numChannels: number,
  sampleRate: number,
  targetFrames: number,
  skipSec: number
): Buffer {
  const bytesPerFrame = numChannels * BYTES_PER_SAMPLE;
  const totalFrames = Math.floor(pcm.length / bytesPerFrame);
  const skipFrames = Math.round(skipSec * sampleRate);

  if (skipFrames + targetFrames > totalFrames) {
    return pcm;
  }

  const startByte = skipFrames * bytesPerFrame;
  const endByte = startByte + targetFrames * bytesPerFrame;

  return Buffer.from(pcm.subarray(startByte, endByte));
}

export function trimToBarLength(
  pcm: Buffer,
  numChannels: number,
  sampleRate: number,
  durationBars: number,
  bpm: number
): Buffer {
  const targetSamplesPerChannel = Math.round(
    durationBars * 4 * (60 / bpm) * sampleRate
  );
  const targetByteLength =
    targetSamplesPerChannel * numChannels * BYTES_PER_SAMPLE;

  if (targetByteLength > 0 && targetByteLength < pcm.byteLength) {
    return Buffer.from(pcm.subarray(0, targetByteLength));
  }

  return pcm;
}

export function detectChannels(
  pcmByteLength: number,
  expectedDurationSec: number,
  sampleRate: number
): number {
  const expectedSamplesPerChannel = Math.round(expectedDurationSec * sampleRate);

  if (expectedSamplesPerChannel <= 0) {
    return 1;
  }

  const raw = pcmByteLength / (expectedSamplesPerChannel * BYTES_PER_SAMPLE);

  if (!Number.isFinite(raw)) {
    return 1;
  }

  const rounded = Math.round(raw);
  if (rounded <= 1) return 1;
  if (rounded >= 2) return 2;
  return rounded;
}

export function parseWavPcm(wavBuffer: Buffer): {
  pcm: Buffer;
  numChannels: number;
  sampleRate: number;
} {
  const riff = wavBuffer.toString("ascii", 0, 4);
  if (riff !== "RIFF") {
    throw new Error("Not a valid WAV file (missing RIFF header)");
  }

  const numChannels = wavBuffer.readUInt16LE(22);
  const sampleRate = wavBuffer.readUInt32LE(24);

  let dataOffset = 36;
  while (dataOffset + 8 < wavBuffer.length) {
    const chunkId = wavBuffer.toString("ascii", dataOffset, dataOffset + 4);
    const chunkSize = wavBuffer.readUInt32LE(dataOffset + 4);
    if (chunkId === "data") {
      return {
        pcm: Buffer.from(wavBuffer.subarray(dataOffset + 8, dataOffset + 8 + chunkSize)),
        numChannels,
        sampleRate,
      };
    }
    dataOffset += 8 + chunkSize;
  }

  throw new Error("Not a valid WAV file (missing data chunk)");
}

/**
 * Decode an MP3 buffer to raw 16-bit signed LE PCM at the given sample rate
 * using the system ffmpeg binary. Returns { pcm, numChannels, sampleRate }.
 */
export function decodeMp3ToPcm(
  mp3: Buffer,
  targetSampleRate = 44_100
): { pcm: Buffer; numChannels: number; sampleRate: number } {
  const MAX_DECODE_BUFFER = 100 * 1024 * 1024;

  // stdin pipe:0 → ffmpeg → stdout pipe:1 as raw s16le PCM.
  // -ac 2 forces stereo so channel count is deterministic.
  const raw = execFileSync("ffmpeg", [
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

  return {
    pcm: Buffer.from(raw),
    numChannels: 2,
    sampleRate: targetSampleRate,
  };
}
