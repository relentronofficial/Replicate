import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ContentDNA,
  EditPlan,
  KNOWN_STEPS,
  STEP_LABELS,
  STYLE_DIMENSIONS,
  StyleDNA,
} from '../src/index.js';
import { type SchemaName, loadFixtures } from './fixtures.js';

const schemas: Record<SchemaName, z.ZodType> = {
  'style-dna': StyleDNA,
  'content-dna': ContentDNA,
  'edit-plan': EditPlan,
};

describe('valid fixtures', () => {
  const fixtures = loadFixtures('valid');

  it('covers every schema', () => {
    expect(new Set(fixtures.map((f) => f.schema))).toEqual(new Set(Object.keys(schemas)));
  });

  it.each(fixtures.map((f) => [f.file, f] as const))('%s parses unchanged', (_file, fixture) => {
    const parsed = schemas[fixture.schema].parse(fixture.data);
    // Parsing must not add, drop or coerce anything: this is the TS half of the
    // TS → JSON → pydantic → JSON → TS round trip (the pydantic half is in workers/analyze).
    expect(parsed).toEqual(fixture.data);
  });
});

describe('invalid fixtures', () => {
  it.each(loadFixtures('invalid').map((f) => [f.file, f] as const))(
    '%s is rejected',
    (_file, fixture) => {
      expect(schemas[fixture.schema].safeParse(fixture.data).success).toBe(false);
    },
  );
});

describe('StyleDNA', () => {
  const allUnknown = Object.fromEntries(STYLE_DIMENSIONS.map((d) => [d, 'unknown']));

  it.each(STYLE_DIMENSIONS)('accepts "unknown" for the %s dimension (AN-1)', (dimension) => {
    expect(StyleDNA.safeParse({ version: 1, ...allUnknown, [dimension]: 'unknown' }).success).toBe(
      true,
    );
  });

  it.each(STYLE_DIMENSIONS)('requires the %s dimension to be present', (dimension) => {
    const doc = {
      version: 1,
      ...Object.fromEntries(Object.entries(allUnknown).filter(([d]) => d !== dimension)),
    };
    expect(StyleDNA.safeParse(doc).success).toBe(false);
  });

  it('rejects a confidence outside 0–1 or for an unknown dimension', () => {
    expect(
      StyleDNA.safeParse({ version: 1, ...allUnknown, confidence: { music: 1.2 } }).success,
    ).toBe(false);
    expect(
      StyleDNA.safeParse({ version: 1, ...allUnknown, confidence: { vibe: 0.5 } }).success,
    ).toBe(false);
  });
});

describe('time ranges', () => {
  const base = {
    version: 1,
    durationSec: 10,
    language: 'ta-en',
    transcript: [],
    shots: [],
    beats: [],
    keyPhrases: [],
    silences: [],
  };

  it('rejects a word whose end is before its start', () => {
    const doc = { ...base, transcript: [{ w: 'vanakkam', s: 2, e: 1 }] };
    expect(ContentDNA.safeParse(doc).success).toBe(false);
  });

  it('rejects an EditPlan segment whose out is not after in', () => {
    const doc = {
      version: 1,
      output: { w: 1080, h: 1920, fps: 30 },
      segments: [{ src: 'source', in: 4, out: 4, speed: 1, crop: { mode: 'center', scale: 1 } }],
    };
    expect(EditPlan.safeParse(doc).success).toBe(false);
  });
});

describe('step labels', () => {
  it.each([...KNOWN_STEPS])('%s has English and Tanglish labels', (step) => {
    expect(STEP_LABELS[step]?.en).toBeTruthy();
    expect(STEP_LABELS[step]?.['ta-Latn']).toBeTruthy();
  });
});
