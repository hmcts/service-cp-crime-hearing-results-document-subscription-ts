// Counts code lines (not blank, not comments) and physical lines in .java/.ts files, as used in
// CODE-COMPARISON.md. Usage: tsx scripts/count-lines.ts <dir> [<dir>...]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) yield* files(full);
    else if (/\.(java|ts)$/.test(name)) yield full;
  }
}

function count(source: string): { code: number; physical: number } {
  let inBlock = false;
  let code = 0;
  const lines = source.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const raw of lines) {
    let line = raw.trim();
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      inBlock = false;
      line = line.slice(end + 2).trim();
    }
    if (line.startsWith('/*')) {
      const end = line.indexOf('*/', 2);
      if (end === -1) {
        inBlock = true;
        continue;
      }
      line = line.slice(end + 2).trim();
    }
    if (line === '' || line.startsWith('//')) continue;
    code += 1;
  }
  return { code, physical: lines.length };
}

for (const dir of process.argv.slice(2)) {
  let total = { files: 0, code: 0, physical: 0 };
  for (const file of files(dir)) {
    const c = count(readFileSync(file, 'utf8'));
    total = { files: total.files + 1, code: total.code + c.code, physical: total.physical + c.physical };
  }
  console.log(`${dir}\t${total.files} files\t${total.code} code\t${total.physical} physical`);
}
