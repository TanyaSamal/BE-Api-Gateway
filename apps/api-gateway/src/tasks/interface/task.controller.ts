import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Headers,
  Delete,
  UseGuards,
  BadRequestException,
  ForbiddenException,
  Query,
} from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { Task } from '../domain/models/task.model';
import { CreateTaskCommand } from '../application/commands/create-task.command';
import { GetTaskQuery } from '../application/queries/get-task.query';
import { CompleteTaskCommand } from '../application/commands/complete-task.command';
import { SkipThrottle } from '@nestjs/throttler';
import { DeleteTaskGuard } from '../casl/delete-task.guard';
import { DeleteTaskCommand } from '../application/commands/delete-task.command';
import { TaskBreakdownService } from '../ai/task-breakdown.service';
import { TaskCreatedWsPayload, TasksGateway } from './tasks.gateway';
import { ApiSecurity, ApiTags } from '@nestjs/swagger';
import { SearchTasksByMetadataQuery } from '../application/queries/search-task-by-metadata.query';
import { TaskEntity } from '../infrastructure/entities/task.entity';
import { AiService } from '../ai/ai.service';
import { PostgresEventStore } from '../infrastructure/persistence/postgres-event.store';
import { ShardRouterService } from '../infrastructure/persistence/shard-router.service';
import { TasksStatsService } from '../infrastructure/persistence/tasks-stats.service';

@ApiTags('Tasks (CQRS & Event Sourcing)')
@ApiSecurity('x-user-id')
@ApiSecurity('x-user-role')
@SkipThrottle()
@Controller('tasks')
export class TaskController {
  // Внедряем встроенные шины CQRS от NestJS
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
    private readonly taskBreakdownService: TaskBreakdownService,
    private readonly tasksGateway: TasksGateway,
    private readonly aiService: AiService,
    private readonly slaveEventStore: PostgresEventStore,
    private readonly shardRouter: ShardRouterService,
    private readonly tasksStatsService: TasksStatsService,
  ) {}

  // Удалить тестовые данные после нагрузочного тестирования из БД
  @Delete('cleanup/test-data')
  @SkipThrottle()
  async cleanupTestData(@Headers('x-user-role') role?: string) {
    if (role !== 'admin') {
      throw new ForbiddenException('Admin role required for cleanup');
    }

    const shards = this.shardRouter.getAllDataSources();
    const perShard = await Promise.all(
      shards.map(({ dataSource }) =>
        dataSource.transaction(async (manager) => {
          const testTasks: Array<{ id: string }> = await manager.query(
            `SELECT id FROM tasks WHERE title LIKE $1`,
            ['Load Test Task VU-%'],
          );

          if (testTasks.length === 0) {
            return 0;
          }

          const ids = testTasks.map((t) => t.id);

          await manager.query(
            `DELETE FROM outbox_events WHERE payload->>'taskId' = ANY($1::text[])`,
            [ids],
          );
          await manager.query(
            `DELETE FROM task_events WHERE task_id = ANY($1::uuid[])`,
            [ids],
          );
          await manager.query(`DELETE FROM tasks WHERE id = ANY($1::uuid[])`, [
            ids,
          ]);

          return ids.length;
        }),
      ),
    );

    return { deletedTasks: perShard.reduce((sum, count) => sum + count, 0) };
  }

  @Get('search/metadata')
  @SkipThrottle()
  searchByMetadata(@Query('filter') rawFilter?: string) {
    let parsedFilter: Record<string, unknown> = {};

    if (rawFilter) {
      try {
        parsedFilter = JSON.parse(rawFilter) as Record<string, unknown>;
      } catch {
        throw new BadRequestException(
          'Invalid JSON in "filter" query parameter',
        );
      }
    }

    return this.queryBus.execute(new SearchTasksByMetadataQuery(parsedFilter));
  }

  @Get('search/similar')
  @SkipThrottle()
  async findSimilarTasks(
    @Query('query') query?: string,
    @Query('taskId') taskId?: string,
    @Query('limit') limit = '5',
  ) {
    let targetEmbedding: number[] | null = null;

    if (taskId) {
      // Находим шард, на котором лежит задача
      const target = await this.shardRouter.findDataSourceByTaskId(taskId);
      if (!target) {
        throw new BadRequestException(
          `Задача #${taskId} не найдена ни на одном шарде`,
        );
      }

      // Поиск задач, похожих на уже существующую задачу по её ID
      const existing = await target.dataSource
        .getRepository(TaskEntity)
        .createQueryBuilder('task')
        .addSelect('task.embedding')
        .where('task.id = :id', { id: taskId })
        .getOne();

      if (!existing?.embedding) {
        throw new BadRequestException(
          'У указанной задачи отсутствует векторный эмбеддинг',
        );
      }
      targetEmbedding = existing.embedding;
    } else if (query?.trim()) {
      // Поиск по произвольной поисковой фразе
      targetEmbedding = await this.aiService.generateEmbedding(query);
    } else {
      throw new BadRequestException(
        'Передайте параметр query (текст) или taskId для поиска похожих задач',
      );
    }

    if (!targetEmbedding) {
      throw new BadRequestException('Не удалось сгенерировать эмбеддинг');
    }

    return this.slaveEventStore.findSimilarTasks(
      targetEmbedding,
      Number(limit) || 5,
      taskId,
    );
  }

  @Get('stats/users')
  @SkipThrottle()
  async getUserTasksStats(
    @Query('authorId') authorId?: string,
    @Query('forceRefresh') forceRefresh?: string,
  ) {
    if (forceRefresh === 'true') {
      await this.tasksStatsService.refreshMaterializedView();
    }
    return this.tasksStatsService.getStats(authorId);
  }

  // 1. Создание задачи (добавляет TaskCreatedEvent)
  @Post()
  async createTask(
    @Body('title') title: string,
    @Body('description') description: string,
    @Body('metadata') metadata: Record<string, unknown> = {},
    @Headers('x-user-id') userId = 'user-1',
  ): Promise<{ id: string }> {
    // Отправляем команду в CommandBus. NestJS сам найдет нужный CreateTaskHandler
    const taskId = await this.commandBus.execute<CreateTaskCommand, string>(
      new CreateTaskCommand(title, description, userId, metadata),
    );
    return { id: taskId };
  }

  // 2. Завершение задачи (добавляет TaskCompletedEvent)
  @Patch(':id/complete')
  async completeTask(
    @Param('id') id: string,
    @Headers('x-2fa-token') twoFactorToken?: string,
    @Headers('x-user-id') userId = 'user-1', // Фолбэк на тестового пользователя
    @Headers('if-match') ifMatch?: string,
    @Body('version') bodyVersion?: number,
  ): Promise<{ success: boolean }> {
    const expectedVersion = this.parseExpectedVersion(ifMatch, bodyVersion);
    await this.commandBus.execute<CompleteTaskCommand, void>(
      new CompleteTaskCommand(id, userId, twoFactorToken, expectedVersion),
    );
    return { success: true };
  }

  // 3. Получение задачи по ID (собирает текущее состояние через replay)
  @Get(':id')
  async getTaskById(@Param('id') id: string): Promise<Task> {
    // Отправляем запрос в QueryBus. NestJS сам вызовет GetTasksHandler
    return await this.queryBus.execute<GetTaskQuery, Task>(
      new GetTaskQuery(id),
    );
  }

  // 4. Удаление задачи (защищено CASL Guard)
  @Delete(':id')
  @UseGuards(DeleteTaskGuard)
  async deleteTask(
    @Param('id') id: string,
    @Headers('x-user-id') userId = 'user-1',
    @Headers('if-match') ifMatch?: string,
    @Body('version') bodyVersion?: number,
  ): Promise<{ success: boolean; deletedTaskId: string }> {
    const expectedVersion = this.parseExpectedVersion(ifMatch, bodyVersion);
    await this.commandBus.execute<DeleteTaskCommand, void>(
      new DeleteTaskCommand(id, userId, expectedVersion),
    );
    return { success: true, deletedTaskId: id };
  }

  @Post('ai-breakdown')
  async aiBreakdown(
    @Body('goal') goal: string,
    @Headers('x-user-id') userId = 'user-1',
  ) {
    if (!goal || !goal.trim()) {
      throw new BadRequestException('Поле goal не может быть пустым');
    }

    // 1. Получаем структурированный массив подзадач от OpenRouter (валидированный через Zod)
    const subtasks = await this.taskBreakdownService.generateSubtasks(goal);

    const createdTasks: TaskCreatedWsPayload[] = [];

    // 2. Сохраняем каждую подзадачу через существующую CQRS-команду
    for (const item of subtasks) {
      const formattedDescription = `${item.description} (Оценка: ~${item.estimatedMinutes} мин.)`;

      const metadata = {
        source: {
          type: 'ai',
          goal,
        },
        estimation: {
          hours: item.estimatedMinutes,
        },
      };

      const taskId = await this.commandBus.execute<CreateTaskCommand, string>(
        new CreateTaskCommand(
          item.title,
          formattedDescription,
          userId,
          metadata,
        ),
      );

      createdTasks.push({
        id: taskId,
        title: item.title,
        description: formattedDescription,
        estimatedMinutes: item.estimatedMinutes,
        authorId: userId,
        status: 'OPEN',
      });
    }

    // 3. Отправляем пачку созданных задач по WebSocket на фронтенд
    this.tasksGateway.notifyTasksCreated(createdTasks);

    return {
      success: true,
      goal,
      count: createdTasks.length,
      tasks: createdTasks,
    };
  }

  private parseExpectedVersion(
    ifMatchHeader?: string,
    bodyVersion?: number,
  ): number | undefined {
    if (ifMatchHeader !== undefined) {
      const parsed = Number(ifMatchHeader.replace(/"/g, '').trim());
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    return bodyVersion !== undefined ? Number(bodyVersion) : undefined;
  }
}
