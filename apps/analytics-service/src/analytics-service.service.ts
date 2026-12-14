import { Inject, Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { IAnalyticsDashboardResponse, TrackEventDto } from '@ai/shared';
import Redis from 'ioredis';

@Injectable()
export class AnalyticsServiceService {
  private isBroken = false; // Флаг для симуляции падения сервиса

  constructor(@Inject('REDIS_CLIENT') private readonly redis: Redis) {}

  toggleChaos(): boolean {
    this.isBroken = !this.isBroken;
    return this.isBroken;
  }

  async getAnalyticsData(
    userId: number,
    period: string = '7_days',
  ): Promise<IAnalyticsDashboardResponse> {
    if (this.isBroken) {
      throw new RpcException('Simulated Analytics Service Failure');
    }

    // Читаем реальные CDC-метрики из Redis (без единого SELECT в Postgres)
    const [createdRaw, completedRaw, dailyMap] = await Promise.all([
      this.redis.get('analytics:cdc:tasks_created'),
      this.redis.get('analytics:cdc:tasks_completed'),
      this.redis.hgetall('analytics:cdc:daily_tasks'),
    ]);

    const totalCreated = Number(createdRaw || 0);
    const totalCompleted = Number(completedRaw || 0);

    // Считаем конверсию (процент выполненных задач от созданных)
    const conversionRate =
      totalCreated > 0
        ? `${Math.round((totalCompleted / totalCreated) * 100)}%`
        : '0%';

    const weekDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const chartData = weekDays.map((day) => ({
      day,
      value: Number(dailyMap?.[day] || 0),
    }));

    return {
      period,
      generatedAt: new Date().toISOString(),
      summary: {
        // Маппим реальные показатели CDC в существующий контракт дашборда
        totalViews: totalCreated,
        clicks: totalCompleted,
        conversionRate,
      },
      chartData,
      mockedForUser: userId,
    };
  }

  logEvent(event: TrackEventDto) {
    console.log(
      `[БЕКГРАУНД ОБРАБОТКА] Получено событие от пользователя #${event.userId}`,
    );
    console.log(`Тип события: ${event.eventName}`);
    console.log(`Доп. свойства:`, event.properties || 'нет');
    console.log(`--- Событие успешно обработано в фоне ---`);
  }
}
