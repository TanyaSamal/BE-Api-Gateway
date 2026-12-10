export interface ITaskResponse {
  id: string | number;
  title: string;
  status?: 'OPEN' | 'COMPLETED' | (string & {});
  version?: number;
  createdAt?: string;
  [key: string]: unknown;
}
