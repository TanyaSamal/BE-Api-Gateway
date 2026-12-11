import {
  Entity,
  PrimaryColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  VersionColumn,
} from 'typeorm';

export type TaskEntityStatus = 'PENDING' | 'OPEN' | 'COMPLETED';

@Entity('tasks')
export class TaskEntity {
  @PrimaryColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 255 })
  title!: string;

  @Column({ type: 'text', default: '' })
  description!: string;

  @Column({ type: 'varchar', length: 32, default: 'PENDING' })
  status!: TaskEntityStatus;

  @Column({
    name: 'author_id',
    type: 'varchar',
    length: 100,
    default: 'user-1',
  })
  authorId!: string;

  @Column({ type: 'jsonb', default: () => "'{}'" })
  metadata!: Record<string, unknown>;

  @Column({ name: 'is_completed', type: 'boolean', default: false })
  isCompleted!: boolean;

  @Column({ name: 'is_deleted', type: 'boolean', default: false })
  isDeleted!: boolean;

  @VersionColumn({ default: 1 })
  version!: number;

  @Column({
    type: 'vector',
    length: 1536,
    nullable: true,
    select: false, // Не тащим 1536 чисел в обычных списках задач, чтобы не раздувать трафик
    transformer: {
      to: (value?: number[] | null): string | null =>
        Array.isArray(value) ? `[${value.join(',')}]` : null,
      from: (value?: string | number[] | null): number[] | null => {
        if (!value) return null;
        if (Array.isArray(value)) return value;
        return value
          .replace(/^\[|\]$/g, '')
          .split(',')
          .map(Number);
      },
    },
  })
  embedding?: number[] | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt!: Date;
}
