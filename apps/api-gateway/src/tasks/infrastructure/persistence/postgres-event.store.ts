import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ITaskEventStore } from '../../domain/repositories/task-event-store.interface';
import { TaskEventEntity } from '../entities/task-event.entity';
import { TaskEntity } from '../entities/task.entity';
import { IEvent } from '../../domain/models/task-events';

@Injectable()
export class PostgresEventStore implements ITaskEventStore {
  constructor(
    @InjectRepository(TaskEventEntity)
    private readonly eventRepo: Repository<TaskEventEntity>,
    @InjectRepository(TaskEntity)
    private readonly taskRepo: Repository<TaskEntity>,
  ) {}

  async saveEvent(event: IEvent): Promise<void> {
    const entity = this.eventRepo.create({
      taskId: event.taskId,
      eventName: event.eventName || event.constructor.name,
      payload: (event.payload as Record<string, unknown>) || {},
      createdAt: event.createdAt || new Date(),
    });
    await this.eventRepo.save(entity);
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

  async getAllTasks(): Promise<TaskEntity[]> {
    return this.taskRepo.find({
      where: { isDeleted: false },
      order: { createdAt: 'DESC' },
    });
  }

  async findByMetadata(filter: Record<string, unknown>): Promise<TaskEntity[]> {
    return this.taskRepo
      .createQueryBuilder('task')
      .where('task.isDeleted = :isDeleted', { isDeleted: false })
      .andWhere('task.metadata @> :filter::jsonb', {
        filter: JSON.stringify(filter),
      })
      .orderBy('task.createdAt', 'DESC')
      .getMany();
  }

  async findSimilarTasks(
    embedding: number[],
    limit = 5,
    excludeTaskId?: string,
  ): Promise<Array<TaskEntity & { similarity: number }>> {
    const vectorLiteral = `[${embedding.join(',')}]`;

    const qb = this.taskRepo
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
  }
}
