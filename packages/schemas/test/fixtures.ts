import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

export type SchemaName = 'style-dna' | 'content-dna' | 'edit-plan';

export interface Fixture {
  file: string;
  schema: SchemaName;
  data: unknown;
}

/** Fixtures are named `<schema>.<case>.json`, e.g. `edit-plan.minimal.json`. */
export function loadFixtures(kind: 'valid' | 'invalid'): Fixture[] {
  return readdirSync(join(dir, kind))
    .filter((f) => f.endsWith('.json'))
    .map((file) => ({
      file,
      schema: file.split('.')[0] as SchemaName,
      data: JSON.parse(readFileSync(join(dir, kind, file), 'utf8')) as unknown,
    }));
}
