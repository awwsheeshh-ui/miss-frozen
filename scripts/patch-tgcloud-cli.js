import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const cliPackagePath = path.join(repoRoot, 'node_modules', '@tgcloud', 'cli', 'package.json');
const snapshotPath = path.join(repoRoot, 'node_modules', '@tgcloud', 'cli', 'src', 'core', 'snapshot.js');
// Versions whose snapshot writer this patch understands. Tasks/schedules need
// 0.3.0 (0.2.0 has no task API); 0.2.0 stays for reference.
const SUPPORTED_CLI_VERSIONS = ['0.2.0', '0.3.0'];

// 0.2.0 writer block.
const original020 = `      const p = moduleToPath(moduleName);
      writeSnapshotFile(p, content);
      newPaths.add(p);`;

// 0.3.0 writer block: non-string bodies are resolved from the fallback there.
// The repo contract is kept: `false` deletes, anything else non-string throws.
const original030 = `      const p = moduleToPath(moduleName);
      let body = content;`;

const replacement030 = `      const p = moduleToPath(moduleName);
      // TGCloud's deploy response uses false for modules absent from the
      // canonical snapshot. Skipping it leaves the path out of newPaths, so the
      // cleanup loop deletes the cached file.
      if (content === false) continue;
      if (typeof content !== 'string') {
        throw new TypeError(
          \`Invalid TGCloud snapshot content for \${moduleName}: expected a string or false deletion marker.\`
        );
      }
      let body = content;`;

const replacement020 = `      const p = moduleToPath(moduleName);
      // TGCloud's deploy response uses false for modules absent from the
      // canonical snapshot. Treat that marker as a deletion, not file content.
      if (content === false) continue;
      if (typeof content !== 'string') {
        throw new TypeError(
          \`Invalid TGCloud snapshot content for \${moduleName}: expected a string or false deletion marker.\`
        );
      }
      writeSnapshotFile(p, content);
      newPaths.add(p);`;

const PATCHES = [
  { original: original030, replacement: replacement030 },
  { original: original020, replacement: replacement020 },
];

export function patchSnapshotSource(source) {
  for (const { replacement } of PATCHES) {
    if (source.includes(replacement)) return source;
  }
  for (const { original, replacement } of PATCHES) {
    const occurrences = source.split(original).length - 1;
    if (occurrences === 1) return source.replace(original, replacement);
  }
  throw new Error(
    'Cannot safely patch TGCloud CLI snapshot writer: no known writer block matched exactly once.'
  );
}

function main() {
  if (!fs.existsSync(cliPackagePath) || !fs.existsSync(snapshotPath)) {
    throw new Error('TGCloud CLI is not installed; cannot apply snapshot compatibility patch.');
  }
  const { version } = JSON.parse(fs.readFileSync(cliPackagePath, 'utf8'));
  if (!SUPPORTED_CLI_VERSIONS.includes(version)) {
    throw new Error(
      `TGCloud snapshot compatibility patch supports @tgcloud/cli ${SUPPORTED_CLI_VERSIONS.join(', ')}; found ${version}.`
    );
  }

  const source = fs.readFileSync(snapshotPath, 'utf8');
  const patched = patchSnapshotSource(source);
  if (patched !== source) fs.writeFileSync(snapshotPath, patched, 'utf8');
  console.log(`Applied @tgcloud/cli ${version} canonical snapshot compatibility patch.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
