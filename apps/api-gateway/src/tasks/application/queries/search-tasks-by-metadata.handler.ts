import { IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Inject } from '@nestjs/common';
import { SLAVE_DB_CONNECTION } from '../../infrastructure/persistence/database.module';
import { PostgresEventStore } from '../../infrastructure/persistence/postgres-event.store';
import { TaskEntity } from '../../infrastructure/entities/task.entity';
import { SearchTasksByMetadataQuery } from './search-task-by-metadata.query';

@QueryHandler(SearchTasksByMetadataQuery)
export class SearchTasksByMetadataHandler implements IQueryHandler<SearchTasksByMetadataQuery> {
  constructor(
    @Inject(SLAVE_DB_CONNECTION)
    private readonly readStore: PostgresEventStore,
  ) {}

  execute(query: SearchTasksByMetadataQuery): Promise<TaskEntity[]> {
    return this.readStore.findByMetadata(query.filter);
  }
}
