import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const run = (helper) => execFileSync(
  process.execPath,
  ['--experimental-loader', './test/helpers/sdk-loader.mjs', helper],
  { cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
);

test('map photo cache: taps read the cache, only /mapcache warm-up forwards', () => {
  assert.match(run('test/helpers/run_map_media_cache.mjs'), /map media cache: OK/);
});

test('user-facing photo paths never forward or copy storage photos', () => {
  for (const p of [
    'tgcloud/lib/map/handler.js',
    'tgcloud/lib/map/rich.js',
    'tgcloud/lib/map/ui.js',
    'tgcloud/lib/rpg/tsunade.js',
    'tgcloud/lib/rpg/jiraiya_discovery.js',
    'tgcloud/lib/pet/ui.js',
    'tgcloud/lib/pet/media.js',
  ]) {
    assert.doesNotMatch(read(p), /forwardMessage|copyMessage/, `${p} must not forward or copy`);
  }
});

test('media.js forwards in one place only (the owner warm-up), and the copy path is gone', () => {
  const s = read('tgcloud/lib/map/media.js');
  assert.equal((s.match(/api\.forwardMessage\(/g) || []).length, 1, 'exactly one forward');
  const code = s.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  assert.doesNotMatch(code, /copyMessage|copyFromStorage|showMapPhoto/, 'no copy path in code');
});

test('/mapcache is owner-only and registered', () => {
  assert.match(read('tgcloud/lib/owner_cmds.js'), /cmd === '\/mapcache'/);
  assert.match(read('tgcloud/lib/command_registry.js'), /cmd: '\/mapcache'[^}]*access: 'owner'/);
  assert.match(read('tgcloud/lib/owner_cmds.js'), /if \(from\.id !== OWNER_ID\)/);
});
