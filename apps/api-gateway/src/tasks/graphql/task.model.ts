import { ObjectType, Field, ID, Int } from '@nestjs/graphql';
import { TaskEventModel } from './task-event.model';

@ObjectType({ description: 'Модель задачи для GraphQL API' })
export class TaskModel {
  @Field(() => ID)
  id!: string;

  @Field()
  title!: string;

  @Field({ nullable: true })
  description?: string;

  @Field(() => Int, { nullable: true })
  estimatedMinutes?: number;

  @Field({ nullable: true })
  authorId?: string;

  @Field({ nullable: true })
  status?: string;

  @Field(() => Int)
  version?: number;

  @Field(() => Date, { nullable: true })
  createdAt?: Date;

  @Field(() => [TaskEventModel], {
    nullable: true,
    description: 'История событий задачи (загружается батчем через DataLoader)',
  })
  events?: TaskEventModel[];
}
