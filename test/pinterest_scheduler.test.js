import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// The Pinterest cases import `sdk`, which only resolves under the loader, so
// they run in a child process (same pattern as the scheduling ledger tests).
test('Pinterest scheduler: scheduling, persistence, auth, publishing, owner gate', () => {
  const res = spawnSync(
    process.execPath,
    ['--experimental-loader', './test/helpers/sdk-loader.mjs', '--test', 'test/helpers/pinterest_cases.mjs'],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
});
