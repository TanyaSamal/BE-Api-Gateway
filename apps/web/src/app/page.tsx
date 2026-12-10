'use client';

import { useCallback, useEffect, useState } from 'react';
import { io, Socket } from 'socket.io-client';
import { useTrace } from '@/context/TraceContext';
import type { ITaskResponse } from '@/types/api';
import { API_URL, ApiHttpError } from '@/lib/api';
import { GET_TASKS_QUERY, GetTasksQueryResponse } from '@/graphql/tasks.queries';

interface TaskCompletedWsPayload {
  taskId: string;
  completedAt: string;
  correlationId?: string;
}

type TaskItem = ITaskResponse & {
  authorId?: string;
  isDeleted?: boolean;
  description?: string;
  estimatedMinutes?: number;
};

export default function TasksPage() {
  const { sendRequest, sendGraphQL } = useTrace();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [metadataJson, setMetadataJson] = useState(
    '{"source":{"type":"manual","priority":"high"}}',
  );
  const [metadataError, setMetadataError] = useState<string | null>(null);
  const [taskId, setTaskId] = useState('');
  const [tasksList, setTasksList] = useState<ITaskResponse[]>([]);
  const [selectedTask, setSelectedTask] = useState<ITaskResponse | null>(null);
  const [isWsConnected, setIsWsConnected] = useState(false);

  // Состояние текущего пользователя для тестирования CASL ABAC
  const [currentUserId, setCurrentUserId] = useState('user-1');
  const [currentUserRole, setCurrentUserRole] = useState<'user' | 'admin'>('user');
  const [caslFeedback, setCaslFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  // Состояния для тестирования AI запроса по разбиению задачи
  const [goal, setGoal] = useState('');
  const [isBreakingDown, setIsBreakingDown] = useState(false);


  // Подключение к WebSocket Gateway и подписка на TaskCompletedEvent
  useEffect(() => {
    const socket: Socket = io(API_URL, {
      transports: ['websocket'],
    });

    socket.on('connect', () => setIsWsConnected(true));
    socket.on('disconnect', () => setIsWsConnected(false));

    socket.on('task.completed', (payload: TaskCompletedWsPayload) => {
      // 1. Мгновенно обновляем статус задачи в списке без перезагрузки страницы
      setTasksList((prev) =>
        prev.map((task) =>
          task.id === payload.taskId
            ? { ...task, status: 'COMPLETED', completedAt: payload.completedAt }
            : task,
        ),
      );

      // 2. Если эта задача открыта в инспекторе агрегата — обновляем и её
      setSelectedTask((prev) =>
        prev && prev.id === payload.taskId
          ? { ...prev, status: 'COMPLETED', completedAt: payload.completedAt }
          : prev,
      );
    });

    socket.on('tasks.created', (newTasks: TaskItem[]) => {
      setTasksList((prev) => {
        const existingIds = new Set(prev.map((t) => t.id));
        const uniqueNew = newTasks.filter((t) => !existingIds.has(t.id));
        return [...uniqueNew, ...prev];
      });
    });

    return () => {
      socket.disconnect();
    };
  }, []);

  const extractTaskId = (data: unknown): string => {
    if (typeof data === 'string') return data;
    if (data && typeof data === 'object') {
      const obj = data as Record<string, unknown>;
      if (typeof obj.id === 'string' || typeof obj.id === 'number') return String(obj.id);
      if (typeof obj.taskId === 'string' || typeof obj.taskId === 'number') return String(obj.taskId);
      if (obj.data) return extractTaskId(obj.data);
    }
    return '';
  };

  // Создание задачи
   const handleCreate = async (e: React.SubmitEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setCaslFeedback(null);
    setMetadataError(null);

    let parsedMetadata: Record<string, unknown> = {};
    if (metadataJson.trim()) {
      try {
        parsedMetadata = JSON.parse(metadataJson) as Record<string, unknown>;
      } catch {
        setMetadataError('Некорректный формат JSON в поле metadata');
        return;
      }
    }

    const res = await sendRequest<ITaskResponse | string>('POST', '/tasks', {
      title: title.trim(),
      description: description.trim(),
      metadata: parsedMetadata,
    }, { 'x-user-id': currentUserId });

    if (res) {
      const resolvedId = extractTaskId(res);
      const createdTask: TaskItem = {
        id: resolvedId,
        title,
        status: 'OPEN',
        authorId: currentUserId,
        isDeleted: false,
      };

      setTitle('');
      setDescription('');
      setTasksList((prev) => [createdTask, ...prev]);
      setSelectedTask(createdTask);
      if (resolvedId) setTaskId(resolvedId);
    }
  };

  // Восстановление состояния агрегата (Task.replay)
  const handleReplay = async (taskId: string | number) => {
    const cleanId = String(taskId ?? '').trim();
    if (!cleanId) return;
    
    const res = await sendRequest<ITaskResponse>('GET', `/tasks/${cleanId}`);
    
    if (res) {
      setSelectedTask(res);
      setTaskId(String(res.id));
      setTasksList((prev) =>
        prev.map((t) => (t.id === String(res.id) ? { ...t, ...res } : t)),
      );
    }
  };

  const getTaskVersion = (id: string): number => {
    if (selectedTask && String(selectedTask.id) === id && selectedTask.version !== undefined) {
      return Number(selectedTask.version);
    }
    const found = tasksList.find((t) => String(t.id) === id);
    return found?.version !== undefined ? Number(found.version) : 1;
  };
  
  // Завершение задачи (отправляем команду — UI обновится по WebSocket от OutboxProcessor!)
  const handleComplete = async (taskId: string | number) => {
    const cleanId = String(taskId ?? '').trim();
    if (!cleanId) return;
    setCaslFeedback(null);

    await sendRequest<ITaskResponse>('PATCH', `/tasks/${taskId}/complete`, undefined, {
      'x-user-id': currentUserId,
      'x-user-role': currentUserRole,
      'If-Match': String(getTaskVersion(cleanId)),
    });
  };

  // Удаление задачи с проверкой прав через CASL Guard
  const handleDelete = async (targetId: string | number) => {
    const cleanId = String(targetId ?? '').trim();
    if (!cleanId) return;
    setCaslFeedback(null);

    const headers: Record<string, string> = {
      'x-user-id': currentUserId,
      'x-user-role': currentUserRole,
      'If-Match': String(getTaskVersion(cleanId)),
    };

    let requestError: unknown = null;

    const res = await sendRequest<{
      success?: boolean;
      message?: string;
      statusCode?: number;
    }>('DELETE', `/tasks/${cleanId}`, undefined, headers, (err) => {
      requestError = err;
    });

    if (res && res.success) {
      setCaslFeedback({
        type: 'success',
        message: `Задача удалена пользователем ${currentUserId} (${currentUserRole})`,
      });
      // Делаем Replay, чтобы получить обновленный агрегат с isDeleted: true
      await handleReplay(cleanId);
    } else if (requestError instanceof ApiHttpError && requestError.status === 409) {
      setCaslFeedback({
        type: 'error',
        message: `⚠️ Конфликт версий (409): ${requestError.message}`,
      });
      // Автоматически подтягиваем актуальную версию задачи из БД
      await handleReplay(cleanId);
    } else if (requestError instanceof ApiHttpError && requestError.status === 403) {
      setCaslFeedback({
        type: 'error',
        message: `403 Forbidden: ${currentUserId} (${currentUserRole}) не может удалить эту задачу`,
      });
    } else {
      setCaslFeedback({
        type: 'error',
        message:
          requestError instanceof Error
            ? requestError.message
            : res?.message || 'Ошибка при удалении задачи',
      });
    }
  };

  // Умная декомпозиция цели через OpenRouter (Vercel AI SDK + Zod)
  const handleAiBreakdown = async (e: React.SubmitEvent) => {
    e.preventDefault();
    if (!goal.trim() || isBreakingDown) return;

    setIsBreakingDown(true);
    setCaslFeedback(null);

    try {
      const res = await sendRequest<{
        success: boolean;
        count: number;
        tasks: TaskItem[];
      }>(
        'POST',
        '/tasks/ai-breakdown',
        { goal },
        { 'x-user-id': currentUserId },
      );

      if (res && res.success) {
        setGoal('');
        setCaslFeedback({
          type: 'success',
          message: `✨ AI разбил цель на ${res.count} подзадач от имени ${currentUserId} (доставлено по WebSocket)`,
        });

        // Страховка на случай, если WS-событие пришло чуть позже или было пропущено
        setTasksList((prev) => {
          const existingIds = new Set(prev.map((t) => String(t.id)));
          const uniqueNew = res.tasks.filter((t) => !existingIds.has(String(t.id)));
          return [...uniqueNew, ...prev];
        });
      } else {
        setCaslFeedback({
          type: 'error',
          message: 'Не удалось выполнить AI-декомпозицию (проверьте OPENROUTER_API_KEY или логи /tracing)',
        });
      }
    } finally {
      setIsBreakingDown(false);
    }
  };

   // Загрузка списка всех задач через GraphQL (вместо REST)
  const loadTasksViaGraphQL = useCallback(async () => {
    try {
      const data = await sendGraphQL<GetTasksQueryResponse>(
        GET_TASKS_QUERY,
        undefined,
        {
          'x-user-id': currentUserId,
          'x-user-role': currentUserRole,
        },
      );

      const tasks = data?.tasks ?? [];

      if (tasks) {
        const mappedTasks: TaskItem[] = tasks.map((t) => ({
          id: String(t.id),
          title: t.title,
          description: t.description ?? undefined,
          status: t.status as ITaskResponse['status'],
          authorId: t.authorId,
          version: t.version,
          createdAt: t.createdAt,
        }));

        setTasksList(mappedTasks);
      }
    } catch (err) {
      console.warn('GraphQL loadTasks error:', err);
      setTasksList([]);
    }
  }, [currentUserId, currentUserRole]);

  // Начальная загрузка при монтировании без синхронного setState внутри useEffect
  useEffect(() => {
    let isMounted = true;

    const initFetch = async () => {
      await Promise.resolve(); // Откладываем вызов sendRequest из синхронной фазы эффекта
      if (!isMounted) return;
      await loadTasksViaGraphQL();
    };

    void initFetch();

    return () => {
      isMounted = false;
    };
  }, [loadTasksViaGraphQL]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-emerald-400">
            Задачи (CQRS + Event Sourcing + Outbox + WS + CASL)
          </h1>
          <div
            className={`text-xs px-2.5 py-1 rounded-full inline-block font-mono ${
              isWsConnected
                ? 'bg-emerald-950 text-emerald-400 border border-emerald-800'
                : 'bg-rose-950 text-rose-400 border border-rose-800'
            }`}
          >
            {isWsConnected ? '● WS Connected' : '○ WS Disconnected'}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void loadTasksViaGraphQL()}
          className="text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-2.5 py-1 rounded-lg font-medium transition"
        >
          ↻ Загрузить список (GraphQL)
        </button>

        {/* Переключатель активного пользователя и роли для проверки CASL */}
        <div className="flex items-center gap-2 bg-slate-200 border border-slate-800 px-3 py-2 rounded-xl">
          <span className="text-xs text-slate-700">Профиль (CASL):</span>
          <select
            value={`${currentUserId}:${currentUserRole}`}
            onChange={(e) => {
              const [uid, role] = e.target.value.split(':');
              setCurrentUserId(uid);
              setCurrentUserRole(role as 'user' | 'admin');
              setCaslFeedback(null);
            }}
            className="text-xs text-emerald-700 font-mono px-2.5 py-1.5 rounded-lg border border-slate-700 focus:outline-none"
          >
            <option value="user-1:user">user-1 (role: user)</option>
            <option value="user-2:user">user-2 (role: user)</option>
            <option value="super-admin:admin">super-admin (role: admin)</option>
          </select>
        </div>
      </div>

      {/* Уведомление от CASL Guard */}
      {caslFeedback && (
        <div
          className={`p-3 rounded-lg border text-xs font-medium ${
            caslFeedback.type === 'error'
              ? 'bg-rose-950/60 border-rose-800 text-rose-300'
              : 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
          }`}
        >
          {caslFeedback.message}
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded-xl border border-slate-800 bg-slate-100/60 p-4"
      >
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`Новая задача от имени ${currentUserId}...`}
            className="flex-1 border border-slate-700 rounded-lg px-3 py-2 text-sm bg-transparent disabled:opacity-50"
          />
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Описание (необязательно)..."
            className="flex-1 border border-slate-700 rounded-lg px-3 py-2 text-sm bg-transparent disabled:opacity-50"
          />
        </div>

        {/* Быстрые шаблоны для JSONB metadata */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">Шаблон metadata (JSONB):</span>
          <button
            type="button"
            onClick={() =>
              setMetadataJson('{"source":{"type":"manual","priority":"high"}}')
            }
            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-300 hover:border-emerald-500"
          >
            🔥 High Priority
          </button>
          <button
            type="button"
            onClick={() =>
              setMetadataJson('{"source":{"type":"ai","priority":"medium"}}')
            }
            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-300 hover:border-emerald-500"
          >
            🤖 AI Tag
          </button>
          <button
            type="button"
            onClick={() => setMetadataJson('{}')}
            className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-slate-300 hover:border-emerald-500"
          >
            Пустой {}
          </button>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            value={metadataJson}
            onChange={(e) => setMetadataJson(e.target.value)}
            placeholder='{"source":{"type":"manual"}}'
            className="flex-1 rounded-lg border border-slate-700 bg-slate-300 px-3 py-2 font-mono text-xs text-emerald-400 focus:border-emerald-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-500"
          >
            POST /tasks
          </button>
        </div>

        {metadataError && (
          <p className="text-xs text-red-400">{metadataError}</p>
        )}
      </form>

      {/* Форма AI-декомпозиции большой цели (OpenRouter + Vercel AI SDK + Zod) */}
      <form
        onSubmit={handleAiBreakdown}
        className="p-4 rounded-xl border border-indigo-800/50 bg-indigo-150/10 space-y-2.5"
      >
        <div className="flex items-center justify-between">
          <label className="text-xs font-semibold text-indigo-600">
            ✨ Умная AI-декомпозиция цели (OpenRouter + Zod + CQRS + WS)
          </label>
          <span className="text-[11px] font-mono text-slate-600">
            POST /tasks/ai-breakdown
          </span>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={goal}
            disabled={isBreakingDown}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Опишите большую цель (например: Запустить MVP доставки кофе за 2 недели)..."
            className="flex-1 border border-slate-700 rounded-lg px-3 py-2 text-sm bg-transparent disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={isBreakingDown || !goal.trim()}
            className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-sm font-medium transition whitespace-nowrap"
          >
            {isBreakingDown ? '⏳ AI думает...' : 'Разбить на задачи'}
          </button>
        </div>
      </form>

      {/* Список задач с реактивным обновлением по WebSocket */}
      <div className="border border-slate-800 rounded-xl overflow-hidden">
        <div className="px-4 py-2.5 bg-slate-800/50 text-xs font-medium text-slate-900 flex justify-between">
          <span>Список задач (обновляется по событию task.completed из Outbox)</span>
          <span>Всего: {tasksList.length}</span>
        </div>

        <ul className="divide-y divide-slate-800">
          {tasksList.map((task) => {
            const isCompleted = task.status === 'COMPLETED';
            const isDeleted = Boolean(task.isDeleted);
            return (
              <li
                key={task.id}
                className={`p-4 flex items-center justify-between gap-4 transition ${
                  isDeleted ? 'bg-rose-950/10 opacity-60' : 'hover:bg-slate-200/30'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-sm font-medium ${
                        isCompleted || isDeleted ? 'line-through text-slate-500' : 'text-slate-400'
                      }`}
                    >
                      {task.title}
                    </span>
                    {Boolean(task.description) && (
                      <p className="text-xs text-slate-400">{String(task.description)}</p>
                    )}
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded font-bold ${
                        isDeleted
                          ? 'bg-rose-950 text-rose-400'
                          : isCompleted
                            ? 'bg-emerald-950 text-emerald-400'
                            : 'bg-amber-950 text-amber-400'
                      }`}
                    >
                      {isDeleted ? 'DELETED' : task.status || 'OPEN'}
                    </span>

                    {Boolean(task.authorId) && (
                      <span className="text-[10px] px-2 py-0.5 rounded font-mono bg-slate-800 text-slate-300 border border-slate-700">
                        author: {String(task.authorId)}
                      </span>
                    )}

                    <span
                      title="Оптимистичная блокировка (If-Match)"
                      className="text-[10px] px-2 py-0.5 rounded font-mono bg-slate-800 text-amber-400 border border-slate-700"
                    >
                      v{Number(task.version ?? 1)}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">{task.id}</div>
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => handleReplay(task.id)}
                    className="bg-indigo-600/80 hover:bg-indigo-600 px-3 py-1.5 rounded-lg text-xs transition"
                  >
                    Replay
                  </button>
                  {!isCompleted && !isDeleted && (
                    <button
                      onClick={() => handleComplete(task.id)}
                      className="bg-amber-600 hover:bg-amber-500 px-3 py-1.5 rounded-lg text-xs font-medium transition"
                    >
                      Завершить
                    </button>
                  )}
                  {!isDeleted && (
                    <button
                      onClick={() => handleDelete(task.id)}
                      className="bg-rose-600 hover:bg-rose-700 text-white px-3 py-1.5 rounded-lg text-xs font-medium transition"
                    >
                      Удалить
                    </button>
                  )}
                </div>
              </li>
            );
          })}

          {tasksList.length === 0 && (
            <li className="p-6 text-center text-xs text-slate-500">
              Создайте первую задачу выше, чтобы протестировать реактивное обновление через WebSocket
            </li>
          )}
        </ul>
      </div>

      {/* Инспектор состояния агрегата (Task.replay) */}
      <div className="space-y-3 pt-2 border-t border-slate-800">
        <div className="flex gap-2">
          <input
            type="text"
            value={taskId}
            onChange={(e) => setTaskId(e.target.value)}
            placeholder="Task ID..."
            className="flex-1 border border-slate-700 rounded-lg px-3 py-2 text-sm"
          />
          <button onClick={() => handleReplay(taskId)} className="bg-indigo-600 hover:bg-indigo-500 px-3 py-2 rounded-lg text-sm">
            GET (Replay)
          </button>
        </div>

        {selectedTask !== null && (
          <pre className="p-4 rounded-lg text-xs text-slate-600 border border-slate-800 overflow-x-auto">
            {JSON.stringify(selectedTask, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}

