export function logRequest({ startedAt, requestId, method, url, statusCode }) {
  const durationMs = Date.now() - startedAt;
  console.log(
    `[${new Date().toISOString()}] ${requestId} ${method} ${url} -> ${statusCode} (${durationMs}ms)`,
  );
}
