/// <reference types="node" />
import { DataSource } from 'typeorm';
import { OutboxEventEntity } from '../entities/outbox-event.entity';
import { TaskEntity } from '../entities/task.entity';
import { TaskEventEntity } from '../entities/task-event.entity';

try {
  (process as NodeJS.Process & { loadEnvFile?: () => void }).loadEnvFile?.();
} catch {
  // Игнорируем отсутствие файла .env в production-контейнере
}

export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.POSTGRES_HOST || 'localhost',
  port: 5432, // хардкод, чтобы миграции всегда шли напрямую в PostgreSQL в обход пулера
  username: process.env.POSTGRES_USER || 'postgres',
  password: process.env.POSTGRES_PASSWORD || 'postgres',
  database: process.env.POSTGRES_DB || 'task_platform',
  entities: [TaskEntity, TaskEventEntity, OutboxEventEntity],
  migrations: [
    'apps/api-gateway/src/tasks/infrastructure/persistence/migrations/*.ts',
  ],
  synchronize: false, // Строго false, работаем через миграции
});
