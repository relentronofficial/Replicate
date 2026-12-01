// Compile-time check: jsonb columns carry the Zod types from @replicut/schemas, not copies.
import type { ContentDNA, EditPlan, StyleDNA } from '@replicut/schemas';
import { expectTypeOf, test } from 'vitest';
import type { contentDnas, generations, styleDnas } from '../src/index.js';

test('jsonb columns use the shared schema types', () => {
  expectTypeOf<typeof styleDnas.$inferSelect.data>().toEqualTypeOf<StyleDNA>();
  expectTypeOf<typeof contentDnas.$inferSelect.data>().toEqualTypeOf<ContentDNA>();
  expectTypeOf<typeof generations.$inferSelect.editPlan>().toEqualTypeOf<EditPlan | null>();
});
