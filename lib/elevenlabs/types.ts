export interface GenerateMusicParams {
  prompt: string;
  music_length_ms: number;
  model_id?: string;
  seed?: number;
  output_format?: string;
}

export interface GenerateSoundEffectParams {
  prompt: string;
  duration_seconds?: number;
  output_format?: string;
}

export interface ElevenLabsClientOptions {
  apiKey: string;
  baseUrl?: string;
}
