import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import Redis from 'ioredis';
import {
  LogicalReplicationService,
  Pgoutput,
  PgoutputPlugin,
} from 'pg-logical-replication';

@Injectable()
export class WalReplicationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(WalReplicationService.name);
  private replicationService: LogicalReplicationService | null = null;
  private isShuttingDown = false;

  private readonly slotName = process.env.CDC_SLOT_NAME || 'tasks_slot';
  private readonly publicationName =
    process.env.CDC_PUBLICATION_NAME || 'tasks_pub';

  constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

  onModuleInit(): void {
    // Запускаем подписку без await, чтобы не блокировать старт HTTP/RMQ сервера NestJS
    void this.startReplication();
  }

  async onModuleDestroy(): Promise<void> {
    this.isShuttingDown = true;
    if (this.replicationService) {
      this.logger.log(`Остановка WAL-подписчика (слот: ${this.slotName})...`);
      await this.replicationService.stop();
    }
  }

  private async startReplication(): Promise<void> {
    // Важно: подключаемся напрямую к PostgreSQL (порт 5432), минуя PgBouncer (6432)
    this.replicationService = new LogicalReplicationService(
      {
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT) || 5432,
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || 'postgres',
        database: process.env.DB_NAME || 'task_platform',
      },
      {
        acknowledge: {
          auto: true,
          timeoutSeconds: 10,
        },
      },
    );

    const plugin = new PgoutputPlugin({
      protoVersion: 1,
      publicationNames: [this.publicationName],
    });

    this.replicationService.on('data', (lsn: string, log: Pgoutput.Message) => {
      this.handleWalMessage(lsn, log);
    });

    this.replicationService.on('error', (err: Error) => {
      this.logger.error(
        `Ошибка логической репликации: ${err.message}`,
        err.stack,
      );
      this.scheduleReconnect();
    });

    try {
      this.logger.log(
        `Подключение к слоту "${this.slotName}" (публикация "${this.publicationName}")...`,
      );
      await this.replicationService.subscribe(plugin, this.slotName);
    } catch (error) {
      const err = error as Error;
      this.logger.error(
        `Не удалось подписаться на слот "${this.slotName}": ${err.message}`,
      );
      this.scheduleReconnect();
    }
  }

  private async handleWalMessage(
    lsn: string,
    log: Pgoutput.Message,
  ): Promise<void> {
    if (log.tag === 'insert' && log.relation.name === 'tasks') {
      const task = log.new;
      const dayOfWeek = new Date(
        task.created_at || Date.now(),
      ).toLocaleDateString('en-US', {
        weekday: 'short',
      }); // 'Mon', 'Tue', 'Wed'...

      const pipeline = this.redis.pipeline();
      // Общее число созданных задач из WAL
      pipeline.incr('analytics:cdc:tasks_created');
      // Распределение по дням недели для графика
      pipeline.hincrby('analytics:cdc:daily_tasks', dayOfWeek, 1);
      // Сохраняем последний обработанный LSN для прозрачности
      pipeline.set('analytics:cdc:last_lsn', lsn);
      await pipeline.exec();

      this.logger.log(
        `🟢 [WAL CDC | LSN: ${lsn}] Новая задача из WAL (без SELECT): ${JSON.stringify(log.new)}`,
      );
    }

    if (log.tag === 'update' && log.relation.name === 'tasks') {
      const oldTask = log.old;
      const newTask = log.new;

      // Если задача перешла в статус COMPLETED — увеличиваем счётчик выполненных
      if (newTask.status === 'COMPLETED' && oldTask?.status !== 'COMPLETED') {
        await this.redis.incr('analytics:cdc:tasks_completed');

        this.logger.log(
          `✅ [WAL CDC | LSN: ${lsn}] Задача ${newTask.id} выполнена (счётчик обновлён)`,
        );
      }
    }
  }

  private scheduleReconnect(): void {
    if (this.isShuttingDown) return;

    this.logger.warn('Повторное подключение к WAL через 5 секунд...');
    setTimeout(() => {
      if (!this.isShuttingDown) {
        void this.startReplication();
      }
    }, 5000);
  }
}
