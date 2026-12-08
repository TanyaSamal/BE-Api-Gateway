import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { trace } from '@opentelemetry/api';
import { AppLogger } from '@ai/shared';
import { IEvent } from '../../domain/models/task-events';
import { ITaskEventStore } from '../../domain/repositories/task-event-store.interface';
import { TaskEventEntity } from '../entities/task-event.entity';
import { OutboxEventEntity } from '../entities/outbox-event.entity';
import { TaskEntity } from '../entities/task.entity';

@Injectable()
export class TransactionalStore implements ITaskEventStore {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(TaskEventEntity)
    private readonly eventRepo: Repository<TaskEventEntity>,
    @InjectRepository(OutboxEventEntity)
    private readonly outboxRepo: Repository<OutboxEventEntity>,
    private readonly logger: AppLogger,
  ) {}

  async saveEventAndOutbox(event: IEvent): Promise<void> {
    this.logger.log(
      `[Transactional Outbox] Старт ACID-транзакции PostgreSQL для события ${event.eventName}`,
      'TransactionalStore',
    );

    const tracer = trace.getTracer('transactional-outbox');
    return tracer.startActiveSpan(
      `Outbox.Save:${event.eventName}`,
      async (span) => {
        try {
          span.setAttribute('task.id', event.taskId);

          // Настоящая ACID-транзакция в PostgreSQL
          await this.dataSource.transaction(async (manager) => {
            // 1. Append-only запись в таблицу task_events
            const eventEntity = manager.create(TaskEventEntity, {
              taskId: event.taskId,
              eventName: event.eventName || event.constructor.name,
              payload: (event.payload as Record<string, unknown>) || {},
              createdAt: event.createdAt || new Date(),
            });
            await manager.save(eventEntity);

            // 2. Обновление проекции (Read Model) в таблице tasks
            if (event.eventName === 'TaskCreatedEvent') {
              const payload = event.payload as {
                title?: string;
                description?: string;
                authorId?: string;
                metadata?: Record<string, unknown>;
              };
              const taskEntity = manager.create(TaskEntity, {
                id: event.taskId,
                title: payload.title || 'Без названия',
                description: payload.description || '',
                status: 'PENDING',
                authorId: payload.authorId || 'user-1',
                metadata: payload.metadata || {},
                isCompleted: false,
                isDeleted: false,
                createdAt: event.createdAt || new Date(),
              });
              await manager.save(taskEntity);
            } else if (event.eventName === 'TaskCompletedEvent') {
              await manager.update(
                TaskEntity,
                { id: event.taskId },
                { status: 'COMPLETED', isCompleted: true },
              );
            } else if (event.eventName === 'TaskDeletedEvent') {
              await manager.update(
                TaskEntity,
                { id: event.taskId },
                { isDeleted: true },
              );
            }

            // 3. Запись исходящего события в таблицу outbox_events
            const outboxEntity = manager.create(OutboxEventEntity, {
              eventName: 'track_action',
              payload: {
                userId: 'system',
                action: event.eventName,
                taskId: event.taskId,
                event: event.payload,
              },
              status: 'PENDING',
            });
            await manager.save(outboxEntity);
          });

          this.logger.log(
            `[Transactional Outbox] Событие, проекция и Outbox для задачи #${event.taskId} зафиксированы в БД!`,
            'TransactionalStore',
          );
        } catch (error) {
          this.logger.error(
            `[❌ Transaction Rollback] Ошибка транзакции PostgreSQL: ${(error as Error).message}`,
            'TransactionalStore',
          );
          throw new Error('Transaction failed');
        } finally {
          span.end();
        }
      },
    );
  }

  async saveEvent(event: IEvent): Promise<void> {
    return this.saveEventAndOutbox(event);
  }

  async getEventsByTaskId(taskId: string): Promise<IEvent[]> {
    const rows = await this.eventRepo.find({
      where: { taskId },
      order: { createdAt: 'ASC' },
    });

    return rows.map((row) => ({
      eventName: row.eventName,
      taskId: row.taskId,
      payload: row.payload,
      createdAt: row.createdAt,
    }));
  }

  async getPendingOutboxEvents(): Promise<OutboxEventEntity[]> {
    return this.outboxRepo.find({
      where: { status: 'PENDING' },
      order: { createdAt: 'ASC' },
      take: 50, // Защита от перегрузки памяти при большом бэклоге
    });
  }

  async markAsProcessed(id: string): Promise<void> {
    await this.outboxRepo.update({ id }, { status: 'PROCESSED' });
    this.logger.log(
      `[📋 Outbox DB] Событие ${id} помечено как PROCESSED в PostgreSQL`,
      'TransactionalStore',
    );
  }
}
