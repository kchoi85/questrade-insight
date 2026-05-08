import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isSupportedTickerRange,
  parseCsvSymbols,
  parseSymbols,
} from '../../src/backend/validators/queryValidators.js';

test('parseCsvSymbols normalizes a comma-separated symbol list', () => {
  assert.deepEqual(parseCsvSymbols('bmnr, rklb, ^gspc'), [
    'BMNR',
    'RKLB',
    '^GSPC',
  ]);
});

test('parseSymbols filters unsupported API symbol input', () => {
  assert.deepEqual(parseSymbols('bmnr, bad symbol, rk-lb, too-long-symbol-name'), [
    'BMNR',
    'RK-LB',
  ]);
});

test('isSupportedTickerRange accepts known chart ranges only', () => {
  assert.equal(isSupportedTickerRange('1d'), true);
  assert.equal(isSupportedTickerRange('decade'), false);
});
