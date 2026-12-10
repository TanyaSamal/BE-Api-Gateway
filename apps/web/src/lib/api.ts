export const API_URL =
  process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const ANALYTICS_INTERNAL_URL = 'http://localhost:3002';

export interface ApiResponse<T> {
  data: T;
  correlationId: string;
  durationMs: number;
}

export class ApiHttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiHttpError';
  }
}

export async function apiRequest<T>(
  endpoint: string,
  options: RequestInit = {},
): Promise<ApiResponse<T>> {
  const correlationId = crypto.randomUUID();
  const start = performance.now();

  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-correlation-id': correlationId,
      ...(options?.headers || {}),
    },
  });

  const durationMs = Math.round(performance.now() - start);
  const serverCorrelationId =
    response.headers.get('x-correlation-id') || correlationId;

  if (!response.ok) {
    const rawText = await response.text();
    let parsedMessage = rawText;
    let errorCode: string | undefined;

    try {
      const json = JSON.parse(rawText) as {
        message?: string | string[];
        code?: string;
      };
      if (json.message) {
        parsedMessage = Array.isArray(json.message)
          ? json.message.join(', ')
          : json.message;
      }
      errorCode = json.code;
    } catch {
      // Если ответ не JSON, оставляем rawText
    }

    throw new ApiHttpError(
      response.status,
      parsedMessage,
      errorCode,
    );
  }

  const data = await response.json();
  return { data, correlationId: serverCorrelationId, durationMs };
}
