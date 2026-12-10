import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { RmqRecord } from '@nestjs/microservices';
import * as request from 'supertest';
import { TasksModule } from '../src/tasks/tasks.module';
import { OutboxProcessor } from '../src/tasks/infrastructure/cron/outbox.processor';
import { Observable, of } from 'rxjs';
import { DataSource, Repository } from 'typeorm';
import { OutboxEventEntity } from '../src/tasks/infrastructure/entities/outbox-event.entity';
import { TaskEventEntity } from '../src/tasks/infrastructure/entities/task-event.entity';
import { TaskEntity } from '../src/tasks/infrastructure/entities/task.entity';

interface QueuedMessage {
  pattern: string;
  record: RmqRecord<TrackActionPayload>;
}

interface TrackActionPayload {
  userId: string | number;
  eventName: string;
  properties: {
    userId: string;
    action: string;
    taskId: string;
  };
}

/**
 * Фейковая очередь RabbitMQ: заменяет ClientProxy 'ANALYTICS_SERVICE'.
 */
class FakeAnalyticsQueue {
  public readonly messages: QueuedMessage[] = [];

  emit(
    pattern: string,
    record: RmqRecord<TrackActionPayload>,
  ): Observable<Record<string, never>> {
    this.messages.push({ pattern, record });
    return of({});
  }
}

/**
 * E2E (PostgreSQL): POST /tasks -> запись в outbox_events (PENDING) -> OutboxProcessor (SKIP LOCKED) -> очередь -> PROCESSED
 */
describe('Tasks -> Outbox -> Queue (E2E PostgreSQL)', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let outboxRepo: Repository<OutboxEventEntity>;
  let processor: OutboxProcessor;
  const queue: FakeAnalyticsQueue = new FakeAnalyticsQueue();
  const createdTaskIds: string[] = [];

  const httpServer = () => app.getHttpServer();

  const runOutboxTick = async (): Promise<void> => {
    await processor.handleOutboxPolling();
    const state = processor as unknown as { isProcessing: boolean };
    expect(state.isProcessing).toBe(false);
  };

  beforeAll(async () => {
    // Замораживаем setInterval, чтобы @Interval(500) не срабатывал сам посреди теста
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'Date'],
    });

    moduleRef = await Test.createTestingModule({
      imports: [TasksModule],
    })
      .overrideProvider('ANALYTICS_SERVICE')
      .useValue(queue)
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();

    dataSource = moduleRef.get<DataSource>(DataSource);
    outboxRepo = dataSource.getRepository(OutboxEventEntity);
    processor = moduleRef.get<OutboxProcessor>(OutboxProcessor);

    // Очищаем возможные старые PENDING-записи в outbox перед стартом тестов
    await outboxRepo.update({ status: 'PENDING' }, { status: 'PROCESSED' });
  }, 30000);

  afterAll(async () => {
    jest.useRealTimers();

    // Удаляем созданные в тесте данные из PostgreSQL, чтобы не засорять БД
    if (dataSource?.isInitialized && createdTaskIds.length > 0) {
      await dataSource
        .createQueryBuilder()
        .delete()
        .from(OutboxEventEntity)
        .where(`payload->>'taskId' IN (:...ids)`, { ids: createdTaskIds })
        .execute();

      await dataSource
        .createQueryBuilder()
        .delete()
        .from(TaskEventEntity)
        .where('task_id IN (:...ids)', { ids: createdTaskIds })
        .execute();

      await dataSource
        .createQueryBuilder()
        .delete()
        .from(TaskEntity)
        .where('id IN (:...ids)', { ids: createdTaskIds })
        .execute();
    }

    if (app) {
      await app.close();
    }
  });

  beforeEach(() => {
    queue.messages.length = 0;
  });

  it('создаёт задачу, кладёт событие в Outbox, процессор отправляет его в очередь и помечает PROCESSED', async () => {
    // 1. POST /tasks
    const response = await request(httpServer())
      .post('/tasks')
      .send({ title: 'E2E PG task', description: 'Outbox flow' })
      .expect(201);

    const body = response.body as { id: string };
    expect(typeof body.id).toBe('string');
    const taskId = body.id;
    createdTaskIds.push(taskId);

    // 2. Запись появилась в таблице outbox_events со статусом PENDING
    const outboxRecord = await outboxRepo
      .createQueryBuilder('outbox')
      .where('outbox.status = :status', { status: 'PENDING' })
      .andWhere(`outbox.payload->>'taskId' = :taskId`, { taskId })
      .getOne();

    expect(outboxRecord).toBeDefined();
    expect(outboxRecord?.status).toBe('PENDING');
    expect(outboxRecord?.eventName).toBe('track_action');
    expect(outboxRecord?.payload).toMatchObject({
      taskId,
      action: 'TaskCreatedEvent',
    });

    // 3. Запускаем один тик фонового процессора (с FOR UPDATE SKIP LOCKED)
    await runOutboxTick();

    // 4. Событие ушло в очередь RabbitMQ
    const sent = queue.messages.find(
      (m) => m.record.data.properties.taskId === taskId,
    );
    expect(sent).toBeDefined();
    expect(sent?.pattern).toBe('track_action');
    expect(sent?.record.data.eventName).toBe('track_action');
    const headers = sent?.record.options?.headers as Record<string, string>;
    expect(headers['x-correlation-id']).toEqual(expect.any(String));

    // 5. В PostgreSQL запись помечена как PROCESSED
    const updatedRecord = await outboxRepo.findOneBy({ id: outboxRecord!.id });
    expect(updatedRecord?.status).toBe('PROCESSED');
  });

  it('не отправляет событие повторно при следующем тике процессора (идемпотентность)', async () => {
    const res = await request(httpServer())
      .post('/tasks')
      .send({ title: 'Idempotent PG', description: 'once' })
      .expect(201);
    createdTaskIds.push((res.body as { id: string }).id);

    await runOutboxTick();
    expect(queue.messages).toHaveLength(1);

    await runOutboxTick();
    expect(queue.messages).toHaveLength(1);
  });

  it('отправляет в очередь отдельное сообщение на каждую созданную задачу', async () => {
    const resA = await request(httpServer())
      .post('/tasks')
      .send({ title: 'PG A', description: 'a' })
      .expect(201);
    const resB = await request(httpServer())
      .post('/tasks')
      .send({ title: 'PG B', description: 'b' })
      .expect(201);

    createdTaskIds.push(
      (resA.body as { id: string }).id,
      (resB.body as { id: string }).id,
    );

    await runOutboxTick();

    expect(queue.messages).toHaveLength(2);
    const taskIds = queue.messages.map((m) => m.record.data.properties.taskId);
    expect(new Set(taskIds).size).toBe(2);
  });
});
