'use client';

import { createContext, useContext, useState, ReactNode, useCallback } from 'react';
import { apiRequest } from '@/lib/api';

export interface RequestLog {
  id: string;
  endpoint: string;
  method: string;
  correlationId: string;
  durationMs: number;
  errorMessage?: string;
  status: 'SUCCESS' | 'ERROR';
  timestamp: string;
}

interface TraceContextType {
  logs: RequestLog[];
  clearLogs: () => void;
  sendRequest: <T>(
    method: string,
    endpoint: string,
    body?: unknown,
    headers?: Record<string, string>,
    onError?: (error: unknown) => void,
  ) => Promise<T | null>;
  sendGraphQL: <TData = unknown, TVariables = Record<string, unknown>>(
    query: string,
    variables?: TVariables,
    headers?: Record<string, string>,
  ) => Promise<TData>;
}

const TraceContext = createContext<TraceContextType | null>(null);

export interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; path?: string[] }>;
}

export function TraceProvider({ children }: { children: ReactNode }) {
  const [logs, setLogs] = useState<RequestLog[]>([]);

  const sendRequest = useCallback(async <T,>(
    method: string,
    endpoint: string,
    body?: unknown,
    headers?: Record<string, string>,
    onError?: (error: unknown) => void,
  ): Promise<T | null> => {
    try {
      const res = await apiRequest<T>(endpoint, {
        method,
        body: body ? JSON.stringify(body) : undefined,
        headers,
      });

      setLogs((prev) => [
        {
          id: crypto.randomUUID(),
          method,
          endpoint,
          correlationId: res.correlationId,
          durationMs: res.durationMs,
          status: 'SUCCESS',
          timestamp: new Date().toLocaleTimeString(),
        },
        ...prev,
      ]);

      return res.data;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      setLogs((prev) => [
        {
          id: crypto.randomUUID(),
          method,
          endpoint,
          correlationId: 'ERROR',
          durationMs: 0,
          status: 'ERROR',
          errorMessage: msg,
          timestamp: new Date().toLocaleTimeString(),
        },
        ...prev,
      ]);
      onError?.(error);
      return null;
    }
  }, []);

  const sendGraphQL = useCallback(async <TData = unknown, TVariables = Record<string, unknown>>(
    query: string,
    variables?: TVariables,
    headers?: Record<string, string>,
  ): Promise<TData> => {
    const response = await sendRequest<GraphQLResponse<TData>>(
      'POST',
      '/graphql',
      { query, variables },
      headers,
    );

    if (response?.errors?.length) {
      throw new Error(response.errors.map((e) => e.message).join('; '));
    }

    if (!response?.data) {
      throw new Error('GraphQL вернул пустой ответ');
    }


    return response.data;
  }, [sendRequest]);

  return (
    <TraceContext.Provider 
      value={{
        logs,
        clearLogs: () => setLogs([]),
        sendRequest,
        sendGraphQL,
      }}
    >
      {children}
    </TraceContext.Provider>
  );
}

export const useTrace = () => {
  const ctx = useContext(TraceContext);
  if (!ctx) throw new Error('useTrace must be used inside TraceProvider');
  return ctx;
};
