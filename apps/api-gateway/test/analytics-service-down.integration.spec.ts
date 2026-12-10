import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { TrackEventDto } from '@ai/shared';
import { of } from 'rxjs';
import { OutboxProcessor } from '../src/tasks/infrastructure/cron/outbox.processor';

describe('Analytics Service Down - Correlation ID (Integration)', () => {
  let app: INestApplication;
  let moduleRef: TestingModule;

  // Mock для RabbitMQ клиента
  const mockAnalyticsClient = {
    emit: jest.fn().mockReturnValue(of({})),
    send: jest.fn().mockReturnValue(of({})),
    connect: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
  };

  // Mock для Redis (включая quit/disconnect для корректного app.close())
  const mockRedis = {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(1),
    on: jest.fn(),
    quit: jest.fn().mockResolvedValue('OK'),
    disconnect: jest.fn(),
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider('ANALYTICS_SERVICE')
      .useValue(mockAnalyticsClient)
      .overrideProvider('REDIS_CLIENT')
      .useValue(mockRedis)
      // Отключаем фоновый @Interval(500) поллинг Outbox на время теста
      .overrideProvider(OutboxProcessor)
      .useValue({ handleOutboxPolling: jest.fn() })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.init();
  }, 30000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('Should return x-correlation-id in response headers', async () => {
    const trackEventDto: TrackEventDto = {
      userId: 123,
      eventName: 'page_view',
      properties: {
        page: '/dashboard',
        referrer: '/home',
      },
    };

    const response = await request(app.getHttpServer())
      .post('/analytics/track')
      .send(trackEventDto)
      .expect(201);

    const correlationId = response.headers['x-correlation-id'];
    expect(correlationId).toBeDefined();
    expect(correlationId.length).toBeGreaterThan(0);
  });

  it('Should use valid UUID for x-correlation-id', async () => {
    const response = await request(app.getHttpServer())
      .post('/analytics/track')
      .send({
        userId: 100,
        eventName: 'validation_test',
      })
      .expect(201);

    const correlationId = response.headers['x-correlation-id'];
    const uuidRegex =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(uuidRegex.test(correlationId)).toBe(true);
  });
});
