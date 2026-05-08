import test from 'node:test';
import assert from 'node:assert/strict';
import { ok, fail } from '../../src/backend/utils/apiResponse.js';

test('ok wraps successful data consistently', () => {
  assert.deepEqual(ok({ value: 42 }), {
    success: true,
    data: { value: 42 },
  });
});

test('fail wraps public errors consistently', () => {
  assert.deepEqual(fail('RATE_LIMITED', 'Try again later'), {
    success: false,
    error: {
      code: 'RATE_LIMITED',
      message: 'Try again later',
    },
  });
});
