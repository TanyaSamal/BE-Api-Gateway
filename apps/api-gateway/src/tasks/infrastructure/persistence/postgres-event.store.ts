import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ITaskEventStore } from '../../domain/repositories/task-event-store.interface';
import { TaskEventEntity } from '../entities/task-event.entity';
import { TaskEntity } from '../entities/task.entity';
import { IEvent } from '../../domain/models/task-events';
import { ShardRouterService } from './shard-router.service';

@Injectable()
export class PostgresEventStore implements ITaskEventStore {
  constructor(
    @InjectRepository(TaskEventEntity)
    private readonly eventRepo: Repository<TaskEventEntity>,
    private readonly shardRouter: ShardRouterService,
  ) {}

  async saveEvent(event: IEvent): Promise<void> {
    const payload = (event.payload as Record<string, unknown>) || {};
    const authorId = (payload.authorId as string) || 'user-1';

    const target =
      event.eventName === 'TaskCreatedEvent'
        ? this.shardRouter.getDataSource(authorId)
        : (await this.shardRouter.findDataSourceByTaskId(event.taskId)) ||
          this.shardRouter.getDataSource(authorId);

    const eventRepo = target.dataSource.getRepository(TaskEventEntity);

    const entity = this.eventRepo.create({
      taskId: event.taskId,
      eventName: event.eventName || event.constructor.name,
      payload,
      createdAt: event.createdAt || new Date(),
    });
    await eventRepo.save(entity);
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

  async getAllTasks(authorId?: string): Promise<TaskEntity[]> {
    // Если передан authorId — запрашиваем строго 1 целевой шард
    if (authorId) {
      const { dataSource } = this.shardRouter.getDataSource(authorId);
      return dataSource.getRepository(TaskEntity).find({
        where: { authorId, isDeleted: false },
        order: { createdAt: 'DESC' },
      });
    }

    // Иначе Scatter-Gather по всем шардам
    const shards = this.shardRouter.getAllDataSources();
    const results = await Promise.all(
      shards.map(({ dataSource }) =>
        dataSource.getRepository(TaskEntity).find({
          where: { isDeleted: false },
          order: { createdAt: 'DESC' },
        }),
      ),
    );

    return results
      .flat()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findByMetadata(
    filter: Record<string, unknown>,
    authorId?: string,
  ): Promise<TaskEntity[]> {
    const targets = authorId
      ? [this.shardRouter.getDataSource(authorId)]
      : this.shardRouter.getAllDataSources();

    const results = await Promise.all(
      targets.map(({ dataSource }) => {
        const qb = dataSource
          .getRepository(TaskEntity)
          .createQueryBuilder('task')
          .where('task.isDeleted = :isDeleted', { isDeleted: false })
          .andWhere('task.metadata @> :filter::jsonb', {
            filter: JSON.stringify(filter),
          })
          .orderBy('task.createdAt', 'DESC');

        if (authorId) {
          qb.andWhere('task.authorId = :authorId', { authorId });
        }

        return qb.getMany();
      }),
    );

    return results
      .flat()
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  async findSimilarTasks(
    embedding: number[],
    limit = 5,
    excludeTaskId?: string,
  ): Promise<Array<TaskEntity & { similarity: number }>> {
    const vectorLiteral = `[${embedding.join(',')}]`;
    const shards = this.shardRouter.getAllDataSources();

    const perShardResults = await Promise.all(
      shards.map(async ({ dataSource }) => {
        const qb = dataSource
          .getRepository(TaskEntity)
          .createQueryBuilder('task')
          .addSelect('task.embedding <=> CAST(:vector AS vector)', 'distance')
          .where('task.isDeleted = :isDeleted', { isDeleted: false })
          .andWhere('task.embedding IS NOT NULL')
          .setParameter('vector', vectorLiteral)
          .orderBy('distance', 'ASC')
          .limit(limit);

        if (excludeTaskId) {
          qb.andWhere('task.id != :excludeTaskId', { excludeTaskId });
        }

        const { entities, raw } = await qb.getRawAndEntities();

        return entities.map((entity, index) => {
          const distance = Number(raw[index]?.distance ?? 1);
          const similarity = Number((1 - distance).toFixed(4));
          return {
            ...entity,
            similarity,
          };
        });
      }),
    );

    // Объединяем результаты со всех шардов и сортируем по убыванию сходства (similarity)
    return perShardResults
      .flat()
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }
}
