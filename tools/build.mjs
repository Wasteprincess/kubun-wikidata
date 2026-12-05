// SPDX-License-Identifier: MPL-2.0
// Schreibt schemas/*.json aus schemas/*.yaml (die Seite lädt JSON, die Quelle bleibt YAML mit Kommentaren).
// Aufruf: npm run build            schreibt alle JSON-Dateien neu
//         node tools/build.mjs --check   meldet nur, ob alle aktuell sind (für die Tests)
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export function schemaFiles() {
  return readdirSync(join(ROOT, 'schemas')).filter(f => f.endsWith('.yaml')).sort();
}
export function loadSchema(file) {
  const doc = yaml.load(readFileSync(join(ROOT, 'schemas', file), 'utf8'));
  if (doc.curation && doc.curation.date instanceof Date) doc.curation.date = doc.curation.date.toISOString().slice(0, 10);
  return doc;
}
export const render = file => JSON.stringify(loadSchema(file), null, 1) + '\n';

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  let stale = false;
  for (const f of schemaFiles()) {
    const out = join(ROOT, 'schemas', f.replace(/\.yaml$/, '.json'));
    const json = render(f);
    const old = existsSync(out) ? readFileSync(out, 'utf8') : null;
    if (process.argv.includes('--check')) { if (old !== json) { console.error(out + ' ist nicht aktuell: npm run build'); stale = true; } else console.log(f + ' aktuell'); }
    else { writeFileSync(out, json); console.log(f + (old === json ? ' unverändert' : ' geschrieben')); }
  }
  if (stale) process.exit(1);
}
