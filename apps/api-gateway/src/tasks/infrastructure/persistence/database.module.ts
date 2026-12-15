import { Module, Global } from '@nestjs/common';
import { SharedModule } from '@ai/shared';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TransactionalStore } from './transactional-store';
import { OutboxEventEntity } from '../entities/outbox-event.entity';
import { TaskEventEntity } from '../entities/task-event.entity';
import { TaskEntity } from '../entities/task.entity';
import { PostgresEventStore } from './postgres-event.store';
import { ShardRouterService } from './shard-router.service';

// Токены для внедрения зависимостей
export const MASTER_DB_CONNECTION = 'MASTER_DB_CONNECTION';
export const SLAVE_DB_CONNECTION = 'SLAVE_DB_CONNECTION';

@Global()
@Module({
  imports: [
    SharedModule,
    TypeOrmModule.forRootAsync({
      useFactory: () => ({
        type: 'postgres',
        host: process.env.POSTGRES_HOST || 'localhost',
        port: Number(process.env.POSTGRES_PORT || 6432),
        username: process.env.POSTGRES_USER || 'postgres',
        password: process.env.POSTGRES_PASSWORD || 'postgres',
        database: process.env.POSTGRES_DB || 'task_platform',
        entities: [TaskEntity, TaskEventEntity, OutboxEventEntity],
        migrations: [__dirname + '/migrations/*{.ts,.js}'],
        migrationsRun: true,
        synchronize: false,
        extra: {
          max: 30, // Клиентский пул Node.js (может быть больше DEFAULT_POOL_SIZE в PgBouncer)
        },
      }),
    }),
    TypeOrmModule.forFeature([TaskEntity, TaskEventEntity, OutboxEventEntity]),
  ],
  providers: [
    PostgresEventStore,
    TransactionalStore,
    {
      provide: MASTER_DB_CONNECTION,
      useExisting: PostgresEventStore,
    },
    {
      provide: SLAVE_DB_CONNECTION,
      useExisting: PostgresEventStore,
    },
    {
      provide: 'EVENT_STORE',
      useExisting: TransactionalStore,
    },
    ShardRouterService,
  ],
  exports: [
    TypeOrmModule,
    PostgresEventStore,
    TransactionalStore,
    MASTER_DB_CONNECTION,
    SLAVE_DB_CONNECTION,
    'EVENT_STORE',
    ShardRouterService,
  ],
})
export class DatabaseModule {}
