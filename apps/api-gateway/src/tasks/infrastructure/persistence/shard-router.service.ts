import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TaskEntity } from '../entities/task.entity';
import { TaskEventEntity } from '../entities/task-event.entity';
import { OutboxEventEntity } from '../entities/outbox-event.entity';

export type ShardId = 'shard_0' | 'shard_1';

@Injectable()
export class ShardRouterService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ShardRouterService.name);
  private readonly shards = new Map<ShardId, DataSource>();

  constructor(
    // Это уже существующий DataSource из DatabaseModule (порт 6432 / PgBouncer)
    private readonly defaultDataSource: DataSource,
  ) {}

  async onModuleInit(): Promise<void> {
    const entities = [TaskEntity, TaskEventEntity, OutboxEventEntity];

    // Первый шард берём готовый (работает через PgBouncer на 6432)
    this.shards.set('shard_0', this.defaultDataSource);

    // Shard 1 (второй независимый контейнер: порт 5433)
    const shard1 = new DataSource({
      type: 'postgres',
      host: process.env.POSTGRES_HOST_SHARD || 'localhost',
      port: Number(process.env.POSTGRES_PORT_SHARD) || 5433,
      username: process.env.POSTGRES_USER_SHARD || 'postgres',
      password: process.env.POSTGRES_PASSWORD_SHARD || 'postgres',
      database: process.env.POSTGRES_DB_SHARD || 'task_platform_shard_2',
      entities,
      migrations: [__dirname + '/migrations/*{.ts,.js}'],
      synchronize: true,
    });

    await shard1.initialize();
    await shard1.query('CREATE EXTENSION IF NOT EXISTS vector;');
    await shard1.synchronize();
    await shard1.runMigrations();

    this.shards.set('shard_1', shard1);

    this.logger.log(
      'Шарды готовы: shard_0 (PgBouncer 6432) и shard_1 (Postgres 5433)',
    );
  }

  async onModuleDestroy(): Promise<void> {
    // Закрываем только shard_1, так как жизненным циклом defaultDataSource управляет TypeOrmModule
    const shard1 = this.shards.get('shard_1');
    if (shard1?.isInitialized) {
      await shard1.destroy();
    }
  }

  /**
   * Детерминированное вычисление шарда по authorId (FNV-1a hash)
   */
  resolveShardId(authorId: string): ShardId {
    const normalized = (authorId || 'user-1').trim();
    let sum = 0;
    for (let i = 0; i < normalized.length; i++) {
      sum += normalized.charCodeAt(i);
    }
    return sum % 2 === 0 ? 'shard_0' : 'shard_1';
  }

  /**
   * Возвращает нужный TypeORM DataSource для конкретного authorId
   */
  getDataSource(authorId: string): {
    shardId: ShardId;
    dataSource: DataSource;
  } {
    const shardId = this.resolveShardId(authorId);
    const dataSource = this.shards.get(shardId);

    if (!dataSource) {
      throw new Error(`DataSource для ${shardId} не инициализирован`);
    }

    this.logger.debug(`Маршрутизация authorId="${authorId}" -> ${shardId}`);
    return { shardId, dataSource };
  }

  /**
   * Для административных/фоновых задач (например, Scatter-Gather по всем шардам)
   */
  getAllDataSources(): Array<{ shardId: ShardId; dataSource: DataSource }> {
    return Array.from(this.shards.entries()).map(([shardId, dataSource]) => ({
      shardId,
      dataSource,
    }));
  }

  // Метод поиска шарда по taskId
  async findDataSourceByTaskId(
    taskId: string,
  ): Promise<{ shardId: ShardId; dataSource: DataSource } | null> {
    const entries = this.getAllDataSources();

    const checks = await Promise.all(
      entries.map(async (entry) => {
        const exists = await entry.dataSource
          .getRepository(TaskEntity)
          .existsBy({ id: taskId });
        return exists ? entry : null;
      }),
    );

    return checks.find((item) => item !== null) || null;
  }
}
