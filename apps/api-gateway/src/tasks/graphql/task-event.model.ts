import { Field, ID, ObjectType } from '@nestjs/graphql';

@ObjectType({ description: 'Событие задачи из Event Store' })
export class TaskEventModel {
  @Field(() => ID)
  id!: string;

  @Field()
  taskId!: string;

  @Field()
  eventName!: string;

  @Field(() => String)
  payload!: string;

  @Field(() => Date)
  createdAt!: Date;
}
