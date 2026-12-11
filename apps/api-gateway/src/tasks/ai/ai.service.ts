import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { createOpenAI, OpenAIProvider } from '@ai-sdk/openai';
import { generateText, embed } from 'ai';
import { AppLogger } from '@ai/shared';

@Injectable()
export class AiService {
  constructor(private readonly logger: AppLogger) {}

  private getClient(): OpenAIProvider {
    const apiKey = process.env.AI_PROVIDER_API_KEY?.trim();
    if (!apiKey) {
      throw new InternalServerErrorException(
        'Переменная AI_PROVIDER_API_KEY не найдена в process.env',
      );
    }

    return createOpenAI({
      baseURL: process.env.AI_PROVIDER_BASE_URL || 'https://api.bycom.by/v1',
      apiKey,
      headers: {
        'HTTP-Referer': 'http://localhost:3000',
        'X-Title': 'NestJS Microservices AI Platform',
      },
    });
  }

  /**
   * Генерация текстового ответа (для декомпозиции и других LLM-задач)
   */
  async generateChatText(params: {
    system: string;
    prompt: string;
    model?: string;
  }): Promise<string> {
    const client = this.getClient();
    const modelName =
      params.model || process.env.AI_PROVIDER_MODEL || 'gemini-3.5-flash-lite';

    this.logger.log(
      `[AI Chat] Запрос к провайдеру (${modelName})...`,
      'AiService',
    );

    const { text } = await generateText({
      model: client.chat(modelName),
      system: params.system,
      prompt: params.prompt,
    });

    return text;
  }

  /**
   * Генерация векторного эмбеддинга для pgvector (через /v1/embeddings)
   */
  async generateEmbedding(text: string): Promise<number[] | null> {
    const cleanText = text.trim();
    if (!cleanText || !process.env.AI_PROVIDER_API_KEY?.trim()) {
      return null;
    }

    const client = this.getClient();
    const embeddingModel =
      process.env.AI_EMBEDDING_MODEL || 'text-embedding-3-small';

    try {
      this.logger.log(
        `[AI Embedding] Генерация вектора (${embeddingModel})...`,
        'AiService',
      );

      const { embedding } = await embed({
        model: client.embedding(embeddingModel),
        value: cleanText,
      });

      return embedding;
    } catch (error) {
      const details =
        (error as { responseBody?: string; message?: string })?.responseBody ||
        (error as Error)?.message ||
        'Unknown embedding error';
      this.logger.warn(
        `[AI Embedding] Не удалось получить эмбеддинг: ${details}`,
      );
      return null; // Не ломаем создание задачи при сбое AI-провайдера
    }
  }
}
