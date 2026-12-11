import { CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { CreateTaskCommand } from './create-task.command';
import { v4 as uuidv4 } from 'uuid';
import { Inject } from '@nestjs/common';
import { ITaskEventStore } from '../../domain/repositories/task-event-store.interface';
import { TaskCreatedEvent } from '../../domain/models/task-events';
import { AiService } from '../../ai/ai.service';

@CommandHandler(CreateTaskCommand)
export class CreateTaskHandler implements ICommandHandler<CreateTaskCommand> {
  constructor(
    @Inject('EVENT_STORE')
    private readonly transactionalStore: ITaskEventStore, // <-- Подключаем TransactionalStore (Outbox)
    private readonly aiService: AiService,
  ) {}

  async execute(command: CreateTaskCommand): Promise<string> {
    const { title, description, authorId, metadata } = command;
    const taskId = uuidv4();

    const embedding = await this.aiService.generateEmbedding(
      `${command.title}. ${command.description || ''}`,
    );

    const event = new TaskCreatedEvent(
      taskId,
      title,
      description,
      authorId,
      metadata || {},
      embedding ?? undefined,
    );

    await this.transactionalStore.saveEvent(event);

    return taskId;
  }
}
