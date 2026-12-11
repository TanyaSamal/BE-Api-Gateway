import { Resolver, Query, ResolveField, Parent } from '@nestjs/graphql';
import { QueryBus } from '@nestjs/cqrs';
import { TaskModel } from './task.model';
import { GetTasksQuery } from '../application/queries/get-tasks.query';
import { SkipThrottle } from '@nestjs/throttler';
import { TasksDataLoader } from './task.dataloader';
import { TaskEventModel } from './task-event.model';

@SkipThrottle()
@Resolver(() => TaskModel)
export class TasksResolver {
  constructor(
    private readonly queryBus: QueryBus,
    private readonly tasksDataLoader: TasksDataLoader,
  ) {}

  @Query(() => [TaskModel], {
    name: 'tasks',
    description: 'Получить список всех задач через CQRS QueryBus',
  })
  async getTasks(): Promise<TaskModel[]> {
    // 1-й SQL-запрос: загрузка списка всех задач
    return this.queryBus.execute(new GetTasksQuery());
  }

  @ResolveField('events', () => [TaskEventModel])
  async getEvents(@Parent() task: TaskModel): Promise<TaskEventModel[]> {
    // 2-й SQL-запрос (батч): DataLoader объединит все вызовы в один SELECT ... WHERE task_id IN (...)
    return this.tasksDataLoader.eventsByTaskIdLoader.load(task.id);
  }
}
