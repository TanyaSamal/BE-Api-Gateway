import { Resolver, Query } from '@nestjs/graphql';
import { QueryBus } from '@nestjs/cqrs';
import { TaskModel } from './task.model';
import { GetTasksQuery } from '../application/queries/get-tasks.query';
import { SkipThrottle } from '@nestjs/throttler';

@SkipThrottle()
@Resolver(() => TaskModel)
export class TasksResolver {
  constructor(private readonly queryBus: QueryBus) {}

  @Query(() => [TaskModel], {
    name: 'tasks',
    description: 'Получить список всех задач через CQRS QueryBus',
  })
  async getTasks(): Promise<TaskModel[]> {
    return this.queryBus.execute(new GetTasksQuery());
  }
}
