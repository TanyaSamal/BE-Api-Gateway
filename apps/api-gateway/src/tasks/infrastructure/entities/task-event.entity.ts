import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  Index,
  PrimaryColumn,
} from 'typeorm';

@Entity('task_events')
export class TaskEventEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'task_id', type: 'uuid' })
  taskId!: string;

  @Column({ name: 'event_name', type: 'varchar', length: 100 })
  eventName!: string;

  @Column({ type: 'jsonb' })
  payload!: Record<string, unknown>;

  @PrimaryColumn({
    name: 'created_at',
    type: 'timestamp without time zone',
    default: () => 'NOW()',
  })
  createdAt!: Date;
}
