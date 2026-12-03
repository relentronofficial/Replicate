// Writes JSON Schema files for every entry in JSON_SCHEMAS into ./json (run after tsc).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { JSON_SCHEMAS } from '../dist/index.js';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'json');
mkdirSync(outDir, { recursive: true });

for (const [name, schema] of Object.entries(JSON_SCHEMAS)) {
  const json = z.toJSONSchema(schema, { target: 'draft-2020-12', unrepresentable: 'throw' });
  writeFileSync(join(outDir, `${name}.json`), JSON.stringify(json, null, 2) + '\n');
  console.log(`wrote json/${name}.json`);
}
