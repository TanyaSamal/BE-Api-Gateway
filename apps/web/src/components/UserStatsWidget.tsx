'use client';

import { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api';

interface UserTaskStat {
  authorId: string;
  completedCount: number;
  overdueCount: number;
  activeCount: number;
  totalCount: number;
  refreshedAt: string;
}

export function UserStatsWidget() {
  const [stats, setStats] = useState<UserTaskStat[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let ignore = false;

    apiRequest<UserTaskStat[]>('/tasks/stats/users')
      .then((response) => {
        if (!ignore) {
          setStats(response.data ?? []);
        }
      })
      .catch((err) => {
        console.error('Ошибка загрузки статистики MV:', err);
      });

    return () => {
      ignore = true;
    };
  }, []);

  const handleRefresh = async () => {
    setLoading(true);
    try {
      const response = await apiRequest<UserTaskStat[]>(
        '/tasks/stats/users?forceRefresh=true',
      );
      setStats(response.data ?? []);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            Быстрая статистика (Materialized View)
          </h3>
          {stats[0]?.refreshedAt && (
            <p className="text-xs text-slate-500">
              Снимок MV от: {new Date(stats[0].refreshedAt).toLocaleTimeString()}
            </p>
          )}
        </div>
        <button
          onClick={handleRefresh}
          disabled={loading}
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {loading ? 'Обновление...' : 'Refresh MV'}
        </button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b text-xs uppercase text-slate-500">
              <th className="py-2">Пользователь</th>
              <th className="py-2 text-emerald-600">Выполнено</th>
              <th className="py-2 text-amber-600">Активные</th>
              <th className="py-2 text-rose-600">Просрочено</th>
              <th className="py-2">Всего</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {stats.map((row) => (
              <tr key={row.authorId}>
                <td className="py-2 font-medium text-slate-800">{row.authorId}</td>
                <td className="py-2 font-semibold text-emerald-600">{row.completedCount}</td>
                <td className="py-2 font-semibold text-amber-600">{row.activeCount}</td>
                <td className="py-2 font-semibold text-rose-600">{row.overdueCount}</td>
                <td className="py-2 text-slate-600">{row.totalCount}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
