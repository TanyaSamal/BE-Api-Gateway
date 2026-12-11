import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  OptimisticLockVersionMismatchError,
  Repository,
} from 'typeorm';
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

  async saveEventAndOutbox(
    event: IEvent,
    expectedVersion?: number,
  ): Promise<void> {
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

          if (expectedVersion !== undefined) {
            span.setAttribute('task.expected_version', expectedVersion);
          }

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
                embedding?: number[] | null;
              };
              const taskEntity = manager.create(TaskEntity, {
                id: event.taskId,
                title: payload.title || 'Без названия',
                description: payload.description || '',
                status: 'PENDING',
                authorId: payload.authorId || 'user-1',
                metadata: payload.metadata || {},
                embedding: payload.embedding ?? null,
                isCompleted: false,
                isDeleted: false,
                createdAt: event.createdAt || new Date(),
              });
              await manager.save(taskEntity);
            } else if (
              event.eventName === 'TaskCompletedEvent' ||
              event.eventName === 'TaskDeletedEvent'
            ) {
              const taskEntity = await manager.findOneBy(TaskEntity, {
                id: event.taskId,
              });

              if (!taskEntity) {
                throw new NotFoundException(
                  `Задача #${event.taskId} не найдена`,
                );
              }

              // Если клиент передал ожидаемую версию и она не совпадает с текущей в БД — бросаем ошибку блокировки
              if (
                expectedVersion !== undefined &&
                taskEntity.version !== expectedVersion
              ) {
                throw new OptimisticLockVersionMismatchError(
                  'TaskEntity',
                  expectedVersion,
                  taskEntity.version,
                );
              }

              if (event.eventName === 'TaskCompletedEvent') {
                taskEntity.status = 'COMPLETED';
                taskEntity.isCompleted = true;
              } else {
                taskEntity.isDeleted = true;
              }

              // save() автоматически обновит поля и инкрементирует @VersionColumn() в БД
              await manager.save(TaskEntity, taskEntity);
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

          // Пробрасываем конфликт версий и 404 без затирания, чтобы ExceptionFilter вернул 409 / 404 на фронтенд
          if (
            error instanceof OptimisticLockVersionMismatchError ||
            error instanceof NotFoundException
          ) {
            throw error;
          }

          throw new Error('Transaction failed');
        } finally {
          span.end();
        }
      },
    );
  }

  async saveEvent(event: IEvent, expectedVersion?: number): Promise<void> {
    return this.saveEventAndOutbox(event, expectedVersion);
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

  /**
   * Конкурентная выборка PENDING событий с блокировкой FOR UPDATE SKIP LOCKED.
   * Выборка, выполнение колбэка отправки и обновление статуса в PROCESSED идут в одной транзакции.
   */
  async processPendingOutboxBatch(
    batchSize: number,
    processor: (events: OutboxEventEntity[]) => Promise<string[]>,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const pendingEvents = await manager
        .createQueryBuilder(OutboxEventEntity, 'outbox')
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .where('outbox.status = :status', { status: 'PENDING' })
        .orderBy('outbox.createdAt', 'ASC')
        .take(batchSize)
        .getMany();

      if (pendingEvents.length === 0) {
        return;
      }

      // Выполняем отправку в RabbitMQ и WebSocket, пока строки заблокированы в БД
      const processedIds = await processor(pendingEvents);

      // Массово обновляем статус для успешно отправленных событий
      if (processedIds.length > 0) {
        await manager
          .createQueryBuilder()
          .update(OutboxEventEntity)
          .set({ status: 'PROCESSED' })
          .whereInIds(processedIds)
          .execute();
      }
    });
  }
}
