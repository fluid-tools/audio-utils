import {
  type ElevenLabsClientOptions,
  type GenerateMusicParams,
  type GenerateSoundEffectParams,
} from "@/lib/elevenlabs/types";

const DEFAULT_BASE_URL = "https://api.elevenlabs.io/v1";

export class ElevenLabsClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(options: ElevenLabsClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  }

  async generateMusic(params: GenerateMusicParams): Promise<Response> {
    const url = new URL(`${this.baseUrl}/music`);

    if (params.output_format !== undefined) {
      url.searchParams.set("output_format", params.output_format);
    }

    const body: Record<string, unknown> = {
      prompt: params.prompt,
      music_length_ms: params.music_length_ms,
    };

    if (params.model_id !== undefined) {
      body.model_id = params.model_id;
    }
    if (params.seed !== undefined) {
      body.seed = params.seed;
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    return response;
  }

  async generateSoundEffect(params: GenerateSoundEffectParams): Promise<Response> {
    const url = new URL(`${this.baseUrl}/sound-generation`);

    if (params.output_format !== undefined) {
      url.searchParams.set("output_format", params.output_format);
    }

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": this.apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: params.prompt,
        duration_seconds: params.duration_seconds,
      }),
    });

    return response;
  }
}
