import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// Group-command latency regressions. Runs in a child process under the sdk loader.
test('group commands: no extra Bot API call on replies, membership written once, commands still recorded', () => {
  const res = spawnSync(
    process.execPath,
    ['--experimental-loader', './test/helpers/sdk-loader.mjs', '--test', 'test/helpers/group_latency_cases.mjs'],
    { encoding: 'utf8' },
  );
  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
});
