import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { ShardRouterService } from './shard-router.service';

export interface UserTaskStatRow {
  authorId: string;
  completedCount: number;
  overdueCount: number;
  activeCount: number;
  totalCount: number;
  refreshedAt: string;
}

@Injectable()
export class TasksStatsService {
  private readonly logger = new Logger(TasksStatsService.name);
  private isRefreshing = false;

  constructor(private readonly shardRouter: ShardRouterService) {}

  /**
   * Фоновое обновление материализованного представления без блокировки чтения (CONCURRENTLY)
   */
  @Interval(30_000)
  async refreshMaterializedView(): Promise<void> {
    if (this.isRefreshing) return;
    this.isRefreshing = true;

    try {
      const shards = this.shardRouter.getAllDataSources();

      await Promise.all(
        shards.map(async ({ shardId, dataSource }) => {
          await dataSource.query(
            'REFRESH MATERIALIZED VIEW CONCURRENTLY user_tasks_stats_mv;',
          );
          this.logger.debug(
            `[MV Refresh | ${shardId}] user_tasks_stats_mv обновлено (CONCURRENTLY)`,
          );
        }),
      );
    } catch (error) {
      this.logger.error(
        `Ошибка обновления user_tasks_stats_mv: ${(error as Error).message}`,
      );
    } finally {
      this.isRefreshing = false;
    }
  }

  /**
   * Быстрое чтение агрегированной статистики из MV (Scatter-Gather по шардам)
   */
  async getStats(authorId?: string): Promise<UserTaskStatRow[]> {
    const targets = authorId
      ? [this.shardRouter.getDataSource(authorId)]
      : this.shardRouter.getAllDataSources();

    const perShard = await Promise.all(
      targets.map(async ({ dataSource }) => {
        const sql = authorId
          ? `SELECT author_id, completed_count, overdue_count, active_count, total_count, refreshed_at FROM user_tasks_stats_mv WHERE author_id = $1`
          : `SELECT author_id, completed_count, overdue_count, active_count, total_count, refreshed_at FROM user_tasks_stats_mv ORDER BY total_count DESC`;

        const rows: Array<Record<string, unknown>> = await dataSource.query(
          sql,
          authorId ? [authorId] : [],
        );

        return rows.map((r) => ({
          authorId: String(r.author_id),
          completedCount: Number(r.completed_count || 0),
          overdueCount: Number(r.overdue_count || 0),
          activeCount: Number(r.active_count || 0),
          totalCount: Number(r.total_count || 0),
          refreshedAt: new Date(String(r.refreshed_at)).toISOString(),
        }));
      }),
    );

    return perShard.flat();
  }
}
