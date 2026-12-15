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
import { ShardId, ShardRouterService } from './shard-router.service';

@Injectable()
export class TransactionalStore implements ITaskEventStore {
  constructor(
    @InjectRepository(OutboxEventEntity)
    private readonly outboxRepo: Repository<OutboxEventEntity>,
    private readonly logger: AppLogger,
    private readonly shardRouter: ShardRouterService,
  ) {}

  async saveEventAndOutbox(
    event: IEvent,
    expectedVersion?: number,
  ): Promise<void> {
    const tracer = trace.getTracer('transactional-outbox');
    return tracer.startActiveSpan(
      `Outbox.Save:${event.eventName}`,
      async (span) => {
        try {
          span.setAttribute('task.id', event.taskId);

          if (expectedVersion !== undefined) {
            span.setAttribute('task.expected_version', expectedVersion);
          }

          // 1. Определяем целевой шард для транзакции
          let target: { shardId: ShardId; dataSource: DataSource };

          if (event.eventName === 'TaskCreatedEvent') {
            const payload = (event.payload as { authorId?: string }) || {};
            const authorId = payload.authorId || 'user-1';
            target = this.shardRouter.getDataSource(authorId);
          } else {
            const found = await this.shardRouter.findDataSourceByTaskId(
              event.taskId,
            );
            if (!found) {
              throw new NotFoundException(`Задача #${event.taskId} не найдена`);
            }
            target = found;
          }

          span.setAttribute('db.shard', target.shardId);
          this.logger.log(
            `[Transactional Outbox | ${target.shardId}] Старт ACID-транзакции для ${event.eventName}`,
            'TransactionalStore',
          );

          // 2. Настоящая ACID-транзакция в выбранном шарде PostgreSQL
          await target.dataSource.transaction(async (manager) => {
            // 1. Append-only запись в таблицу task_events
            const eventEntity = manager.create(TaskEventEntity, {
              taskId: event.taskId,
              eventName: event.eventName || event.constructor.name,
              payload: (event.payload as Record<string, unknown>) || {},
              createdAt: event.createdAt || new Date(),
            });
            await manager.save(eventEntity);

            // Обновление проекции (Read Model) в таблице tasks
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

            // 3. Запись исходящего события в таблицу outbox_events на том же шарде
            const outboxEntity = manager.create(OutboxEventEntity, {
              eventName: 'track_action',
              payload: {
                userId: 'system',
                action: event.eventName,
                taskId: event.taskId,
                shardId: target.shardId,
                event: event.payload,
              },
              status: 'PENDING',
            });
            await manager.save(outboxEntity);
          });

          this.logger.log(
            `[Transactional Outbox | ${target.shardId}] Событие, проекция и Outbox для задачи #${event.taskId} зафиксированы в БД!`,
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
    const target = await this.shardRouter.findDataSourceByTaskId(taskId);
    if (!target) {
      return [];
    }

    const rows = await target.dataSource.getRepository(TaskEventEntity).find({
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
   * Обрабатывает PENDING события Outbox на ВСЕХ шардах (Scatter-Gather для воркера)
   */
  async processPendingOutboxBatch(
    batchSize: number,
    processor: (events: OutboxEventEntity[]) => Promise<string[]>,
  ): Promise<void> {
    const shards = this.shardRouter.getAllDataSources();

    await Promise.all(
      shards.map(async ({ dataSource }) => {
        await dataSource.transaction(async (manager) => {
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

          const processedIds = await processor(pendingEvents);

          if (processedIds.length > 0) {
            await manager
              .createQueryBuilder()
              .update(OutboxEventEntity)
              .set({ status: 'PROCESSED' })
              .whereInIds(processedIds)
              .execute();
          }
        });
      }),
    );
  }
}
