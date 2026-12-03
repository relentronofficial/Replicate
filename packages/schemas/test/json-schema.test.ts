import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { JSON_SCHEMAS } from '../src/index.js';

const jsonDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'json');

describe('exported JSON Schema', () => {
  it.each(Object.entries(JSON_SCHEMAS))('json/%s.json matches the Zod source', (name, schema) => {
    const onDisk = JSON.parse(readFileSync(join(jsonDir, `${name}.json`), 'utf8')) as unknown;
    expect(onDisk).toEqual(z.toJSONSchema(schema, { target: 'draft-2020-12' }));
  });
});
