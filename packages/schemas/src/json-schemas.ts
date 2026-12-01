import { ContentDNA } from './content-dna.js';
import { EditPlan } from './edit-plan.js';
import { StyleDNA } from './style-dna.js';

/** Schemas exported as JSON Schema (`json/<name>.json`) and turned into pydantic models. */
export const JSON_SCHEMAS = {
  'style-dna.v1': StyleDNA,
  'content-dna.v1': ContentDNA,
  'edit-plan.v1': EditPlan,
} as const;
