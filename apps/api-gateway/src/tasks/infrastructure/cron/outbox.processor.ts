import { Injectable, Inject } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ClientProxy, RmqRecordBuilder } from '@nestjs/microservices';
import { TransactionalStore } from '../persistence/transactional-store';
import { v4 as uuidv4 } from 'uuid';
import { TasksGateway } from '../../interface/tasks.gateway';
import { lastValueFrom } from 'rxjs';

@Injectable()
export class OutboxProcessor {
  private isProcessing = false;

  constructor(
    @Inject('EVENT_STORE') private readonly eventStore: TransactionalStore,
    @Inject('ANALYTICS_SERVICE') private readonly analyticsClient: ClientProxy,
    private readonly tasksGateway: TasksGateway,
  ) {}

  @Interval(500)
  async handleOutboxPolling(): Promise<void> {
    // Защита от наложения циклов, если прошлая пачка ещё отправляется по сети
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      await this.eventStore.processPendingOutboxBatch(
        50,
        async (pendingEvents) => {
          console.log(
            `[🤖 Outbox Processor] Найдено ${pendingEvents.length} событий для отправки...`,
          );

          const processedIds: string[] = [];

          for (const event of pendingEvents) {
            const correlationId = uuidv4();
            const pattern = 'track_action';
            const payload = {
              userId: event.payload.userId || 1,
              eventName: event.eventName,
              properties: event.payload,
            };

            const record = new RmqRecordBuilder(payload)
              .setOptions({
                headers: {
                  'x-correlation-id': correlationId,
                },
              })
              .build();

            // 1. Посылаем в RabbitMQ и ждём подтверждения отправки от клиента
            await lastValueFrom(this.analyticsClient.emit(pattern, record));
            console.log(
              `[🚀 Outbox Sent] Событие ${event.id} выброшено в RabbitMQ`,
            );

            // 2. Транслируем завершение задачи по WebSocket на фронтенд
            if (event.payload.action === 'TaskCompletedEvent') {
              this.tasksGateway.notifyTaskCompleted({
                taskId: String(event.payload.taskId),
                completedAt: new Date().toISOString(),
                correlationId,
              });
            }

            // 3. Транслируем удаление задачи по WebSocket на фронтенд
            if (event.payload.action === 'TaskDeletedEvent') {
              this.tasksGateway.notifyTaskDeleted(String(event.payload.taskId));
            }

            processedIds.push(event.id);
          }

          return processedIds;
        },
      );
    } catch (error) {
      console.error(
        '[❌ Outbox Processor Error] Ошибка обработки исходящих сообщений:',
        error,
      );
    } finally {
      this.isProcessing = false;
    }
  }
}
