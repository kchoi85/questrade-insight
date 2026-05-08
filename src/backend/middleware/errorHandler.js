import { RESPONSE_CODES } from '../config/constants.js';
import { fail } from '../utils/apiResponse.js';

export function publicErrorPayload(error, setup) {
  const status = Number(error.statusCode || 500);
  const code =
    status === 429
      ? RESPONSE_CODES.rateLimited
      : status === 404
        ? RESPONSE_CODES.notFound
        : RESPONSE_CODES.unexpected;

  return fail(code, error.message || 'Unexpected server error', setup);
}
