import { Injectable, Scope } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
// eslint-disable-next-line @typescript-eslint/no-require-imports
import DataLoader = require('dataloader');
import { TaskEventEntity } from '../infrastructure/entities/task-event.entity';
import { TaskEventModel } from './task-event.model';

@Injectable({ scope: Scope.REQUEST }) // область видимости на один HTTP-запрос, чтобы кэш DataLoader создавался заново
export class TasksDataLoader {
  public readonly eventsByTaskIdLoader: DataLoader<string, TaskEventModel[]>;

  constructor(
    @InjectRepository(TaskEventEntity)
    private readonly taskEventRepo: Repository<TaskEventEntity>,
  ) {
    this.eventsByTaskIdLoader = new DataLoader<string, TaskEventModel[]>(
      async (taskIds: readonly string[]) => {
        // Выполняется РОВНО ОДИН SQL-запрос с оператором IN (...), не гарантирует порядок по ID
        const allEvents = await this.taskEventRepo.find({
          where: { taskId: In([...taskIds]) },
          order: { createdAt: 'ASC' },
        });

        // Группируем события по taskId
        const eventsMap = new Map<string, TaskEventModel[]>();
        for (const event of allEvents) {
          const list = eventsMap.get(event.taskId) ?? [];
          list.push({
            id: event.id,
            taskId: event.taskId,
            eventName: event.eventName,
            payload: JSON.stringify(event.payload),
            createdAt: event.createdAt,
          });
          eventsMap.set(event.taskId, list);
        }

        // DataLoader строго требует вернуть массив в том же порядке и той же длины, что и taskIds
        return taskIds.map((id) => eventsMap.get(id) ?? []);
      },
    );
  }
}
