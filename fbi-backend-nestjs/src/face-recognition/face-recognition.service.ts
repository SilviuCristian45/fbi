import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FaceRecognitionConfig } from '../config/configuration';

export interface FaceMatchItem {
  url: string;
  confidence: number;
}

export interface CheckImageFaceRecognitionResponse {
  matches: FaceMatchItem[];
}

@Injectable()
export class FaceRecognitionService {
  private readonly logger = new Logger(FaceRecognitionService.name);
  private readonly config: FaceRecognitionConfig;

  constructor(private readonly configService: ConfigService) {
    this.config =
      this.configService.get<FaceRecognitionConfig>('faceRecognition')!;
  }

  async checkImageFaceRecognitionMatch(
    imageUrl: string,
  ): Promise<CheckImageFaceRecognitionResponse> {
    const response = await fetch(`${this.config.url}/fast-search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-FBI-Key': this.config.apiKey,
      },
      body: JSON.stringify({ image_to_verify_url: imageUrl }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      this.logger.warn(`AI Error: ${response.status} - ${errorText}`);
      throw new Error(`AI Error: ${response.status} - ${errorText}`);
    }

    return (await response.json()) as CheckImageFaceRecognitionResponse;
  }
}
