// Deploy-time guard. The platform compiles tgcloud modules for real; the test
// stub exports every name from every path, so a wrong import path only fails in
// production. This test enforces the documented import paths (docs/tgcloud-sdk.md):
//   root 'sdk'    → db, api, fetch, FormData, InputFile, BotApiError, EndpointError, tasks, TaskError
//   'sdk/db'      → table, columns, eq/and/…, sql
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = new URL('../tgcloud/', import.meta.url).pathname;
const ROOT_EXPORTS = new Set(['db', 'api', 'fetch', 'FormData', 'InputFile', 'BotApiError', 'EndpointError', 'tasks', 'TaskError']);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.js') && !name.startsWith('source_snapshot')) out.push(p);
  }
  return out;
}

test('tgcloud modules import SDK names only from the paths the platform exports', () => {
  const bad = [];
  for (const file of walk(ROOT)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'sdk'\s*;/g)) {
      for (const raw of m[1].split(',')) {
        const name = raw.trim().split(/\s+as\s+/)[0];
        if (name && !ROOT_EXPORTS.has(name)) bad.push(`${relative(ROOT, file)}: '${name}' is not exported by 'sdk' (use 'sdk/db' for db helpers)`);
      }
    }
  }
  assert.deepEqual(bad, []);
});
