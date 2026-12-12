'use client';

import { SemanticSearchWidget } from '@/components/SemanticSearchWidget';
import { useTrace } from '@/context/TraceContext';
import { useState } from 'react';

interface TaskItem {
  id: string;
  title: string;
  description?: string;
  status: string;
  authorId?: string;
  metadata?: Record<string, unknown>;
}

const PRESETS = [
  { label: '🤖 Создано ИИ', value: '{"source":{"type":"ai"}}' },
  { label: '🔥 High Priority', value: '{"source":{"priority":"high"}}' },
  { label: '📋 Все задачи (пустой фильтр)', value: '{}' },
];

export default function SearchPage() {
  const { sendRequest } = useTrace();
  const [filterJson, setFilterJson] = useState('{"source":{"type":"ai"}}');
  const [results, setResults] = useState<TaskItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSearch = async (customJson?: string) => {
    const queryStr = customJson ?? filterJson;
    setError(null);
    setLoading(true);

    try {
      // Валидируем JSON на клиенте перед отправкой
      JSON.parse(queryStr);
      const encoded = encodeURIComponent(queryStr);
      const data = await sendRequest<TaskItem[]>(
        'GET',
        `/tasks/search/metadata?filter=${encoded}`,
      );
      setResults(Array.isArray(data) ? data : []);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Ошибка JSON или запроса: ${err.message}`
          : 'Некорректный JSON фильтр',
      );
      setResults(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <div className="rounded-xl border border-slate-700 p-5 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">
              Поиск по JSONB метаданным (PostgreSQL GIN + @&gt;)
            </h3>
            <p className="text-xs text-slate-400">
              Фильтрация по вложенным ключам колонки <code>metadata</code> через QueryBuilder
            </p>
          </div>
        </div>

        {/* Быстрые пресеты */}
        <div className="mb-3 flex flex-wrap gap-2">
          {PRESETS.map((preset) => (
            <button
              key={preset.value}
              type="button"
              onClick={() => {
                setFilterJson(preset.value);
                void handleSearch(preset.value);
              }}
              className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1 text-xs text-slate-200 transition hover:border-indigo-500 hover:bg-slate-700"
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Поле ввода произвольного JSON */}
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={filterJson}
            onChange={(e) => setFilterJson(e.target.value)}
            placeholder='{"source":{"type":"ai"}}'
            className="flex-1 rounded-lg border border-slate-700 px-3 py-2 font-mono text-sm text-emerald-400 focus:border-indigo-500 focus:outline-none"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => void handleSearch()}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            {loading ? 'Поиск...' : 'Найти (@>)'}
          </button>
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-red-500/40 bg-red-950/40 p-2.5 text-xs text-red-300">
            {error}
          </div>
        )}

        {/* Результаты поиска */}
        {results !== null && (
          <div className="mt-4 space-y-2">
            <div className="text-xs font-medium text-slate-400">
              Найдено записей: <span className="text-white">{results.length}</span>
            </div>

            {results.length === 0 ? (
              <p className="text-xs text-slate-500">
                Задачи с такими вложенными метаданными не найдены.
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {results.map((task) => (
                  <div
                    key={task.id}
                    className="rounded-lg border border-slate-800 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-600">{task.title}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                        {task.status}
                      </span>
                    </div>
                    {task.metadata && Object.keys(task.metadata).length > 0 && (
                      <pre className="mt-2 overflow-x-auto rounded p-2 font-mono text-[11px] text-emerald-400">
                        {JSON.stringify(task.metadata, null, 2)}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <SemanticSearchWidget />
    </>
  );
}
