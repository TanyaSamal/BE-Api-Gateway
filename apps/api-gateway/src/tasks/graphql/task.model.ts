import { ObjectType, Field, ID, Int } from '@nestjs/graphql';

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

  @Field(() => Int) version?: number;

  @Field(() => Date, { nullable: true })
  createdAt?: Date;
}
