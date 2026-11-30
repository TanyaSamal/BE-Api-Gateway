export interface GraphQLTask {
  id: string;
  title: string;
  description?: string | null;
  status: 'PENDING' | 'COMPLETED';
  authorId: string;
  createdAt?: string;
}

export interface GetTasksQueryResponse {
  tasks: GraphQLTask[];
}

export const GET_TASKS_QUERY = `
  query GetTasks {
    tasks {
      id
      title
      description
      status
      authorId
      createdAt
    }
  }
`;
