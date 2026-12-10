import { IEvent } from './task-events';

export type TaskStatus = 'PENDING' | 'COMPLETED';

export class Task {
  public id!: string;
  public title!: string;
  public description!: string;
  public status!: TaskStatus;
  public createdAt!: Date;
  public authorId!: string;
  public metadata: Record<string, unknown> = {};
  public version = 1;
  public isCompleted = false;
  public isDeleted = false;

  constructor() {}

  /**
   * Метод Replay: принимает историю событий по конкретной задаче
   * и последовательно применяет их для вычисления текущего состояния.
   */
  public static replay(events: IEvent[]): Task {
    if (!events || events.length === 0) {
      throw new Error(
        'Невозможно восстановить состояние: история событий пуста',
      );
    }

    const task = new Task();

    for (const event of events) {
      switch (event.eventName) {
        case 'TaskCreatedEvent': {
          const payload = event.payload as {
            title: string;
            description: string;
            authorId?: string;
            metadata?: Record<string, unknown>;
          };
          task.id = event.taskId;
          task.title = payload.title;
          task.description = payload.description;
          task.status = 'PENDING';
          task.createdAt = event.createdAt;
          task.authorId = payload.authorId || 'user-1';
          task.metadata = payload.metadata || {};
          task.version = events.length;
          break;
        }

        case 'TaskCompletedEvent':
          task.status = 'COMPLETED';
          task.isCompleted = true;
          break;

        case 'TaskDeletedEvent':
          task.isDeleted = true;
          break;

        default:
          console.warn(
            `[DDD Replay] Неизвестный тип события: ${event.eventName}`,
          );
      }
    }

    return task;
  }
}
