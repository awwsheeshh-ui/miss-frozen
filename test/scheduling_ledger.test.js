import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The scheduling cases import `sdk`, which only resolves under the loader, so
// they run in a child process (same pattern as the other harness tests).
test('native scheduling ledger: time, horizon, duplicates, retries, outbox, recovery', () => {
  const res = spawnSync(
    process.execPath,
    ['--experimental-loader', './test/helpers/sdk-loader.mjs', '--test', 'test/helpers/scheduling_ledger_cases.mjs'],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
});
