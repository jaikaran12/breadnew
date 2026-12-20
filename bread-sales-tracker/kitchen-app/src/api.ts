import type { Chef, DayData, Entry, Kind, Setup } from './types';

/** The server answered with an error (wrong PIN, validation problem, ...). */
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

/** Could not reach the server at all (no internet, server down, timeout). */
export class NetworkError extends Error {
  constructor() {
    super('network');
  }
}

export function isTemporaryFailure(err: unknown): boolean {
  return err instanceof NetworkError || (err instanceof ApiError && (err.status >= 500 || err.status === 429 || err.status === 408));
}

let token: string | null = null;

export function setToken(value: string | null) {
  token = value;
}

// The app is always served by the same server as the API (also inside the Android app).
async function request<T>(method: string, path: string, body?: unknown, timeoutMs = 30000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch {
    throw new NetworkError();
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; code?: string };
    throw new ApiError(res.status, d.error || `Server error ${res.status}`, d.code);
  }
  return data as T;
}

export const api = {
  login: (phone: string, pin: string) => request<{ token: string; chef: Chef }>('POST', '/api/kitchen/login', { phone, pin }),
  setup: () => request<Setup>('GET', '/api/kitchen/setup'),
  day: (date: string) => request<Omit<DayData, 'fetchedAt'>>('GET', `/api/kitchen/day?date=${encodeURIComponent(date)}`),
  addEntries: (entry: {
    batchId: string;
    kind: Kind;
    driverId: number | null;
    items: Array<{ productId: number; quantity: number }>;
    note?: string;
    enteredAt: string;
  }) => request<{ entries: Entry[]; created: boolean }>('POST', '/api/kitchen/entries', entry),
};
