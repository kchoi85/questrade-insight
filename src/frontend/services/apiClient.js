const DEFAULT_TIMEOUT_MS = 20_000;
const API_BASE_URL =
  typeof window !== 'undefined' && window.location.port === '5176'
    ? 'http://localhost:5177'
    : '';

export class ApiClientError extends Error {
  constructor(message, { status, payload } = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.payload = payload;
  }
}

export async function apiRequest(path, options = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(
    () => controller.abort(),
    options.timeoutMs || DEFAULT_TIMEOUT_MS,
  );

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      cache: options.cache || 'no-store',
      headers: {
        Accept: 'application/json',
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const payload = await response.json().catch(() => null);

    if (!response.ok) {
      const error = new ApiClientError(
        payload?.error?.message || payload?.error || 'Request failed.',
        { status: response.status, payload },
      );
      error.setup = payload?.error?.details || payload?.setup;
      throw error;
    }

    return payload?.success && 'data' in payload ? payload.data : payload;
  } finally {
    window.clearTimeout(timeout);
  }
}
