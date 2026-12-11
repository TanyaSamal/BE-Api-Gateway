import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';
import { z } from 'zod';
import { AppLogger } from '@ai/shared';
import { AiService } from './ai.service';

// Zod-схема строгого контракта ответа от LLM
export const SubtaskBreakdownSchema = z.object({
  subtasks: z
    .array(
      z.object({
        title: z.string().min(1),
        description: z.string().min(1),
        estimatedMinutes: z.number().int().min(5),
      }),
    )
    .min(2)
    .max(7),
});

export type SubtaskBreakdownItem = z.infer<
  typeof SubtaskBreakdownSchema
>['subtasks'][number];

@Injectable()
export class TaskBreakdownService {
  constructor(
    private readonly logger: AppLogger,
    private readonly aiService: AiService,
  ) {}

  async generateSubtasks(goal: string): Promise<SubtaskBreakdownItem[]> {
    try {
      const text = await this.aiService.generateChatText({
        system: `Ты опытный технический тимлид. Разбей цель пользователя на 3–6 конкретных подзадач с оценкой времени в минутах.
        Ответь СТРОГО валидным JSON-объектом без markdown-разметки и пояснений в следующем формате:
        {
          "subtasks": [
            {
              "title": "Название задачи",
              "description": "Описание шагов",
              "estimatedMinutes": 30
            }
          ]
        }`,
        prompt: `Цель пользователя: ${goal}`,
      });

      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error(`Модель не вернула JSON: ${text.slice(0, 150)}`);
      }

      const rawParsed: unknown = JSON.parse(jsonMatch[0]);
      const validated = SubtaskBreakdownSchema.parse(rawParsed);
      return validated.subtasks;
    } catch (error) {
      const details =
        (error as { responseBody?: string; message?: string })?.responseBody ||
        (error as Error)?.message ||
        'Unknown AI error';
      this.logger.error(
        `[AI Breakdown] Ошибка генерации: ${details}`,
        'TaskBreakdownService',
      );
      throw new InternalServerErrorException(
        `Не удалось выполнить AI-декомпозицию цели: ${details}`,
      );
    }
  }
}
