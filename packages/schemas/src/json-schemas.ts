import { ContentDNA } from './content-dna.js';
import { EditPlan } from './edit-plan.js';
import { AnalyzeRefInput, AnalyzeRefResult, AnalyzeSrcInput, AnalyzeSrcResult } from './jobs.js';
import { JobDelivery, JobFailure, JobProgressReport } from './pipeline.js';
import { StyleDNA } from './style-dna.js';

/** Schemas exported as JSON Schema (`json/<name>.json`) and turned into pydantic models. */
export const JSON_SCHEMAS = {
  'style-dna.v1': StyleDNA,
  'content-dna.v1': ContentDNA,
  'edit-plan.v1': EditPlan,
  'job-delivery': JobDelivery,
  'job-progress-report': JobProgressReport,
  'job-failure': JobFailure,
  'analyze-ref-input': AnalyzeRefInput,
  'analyze-ref-result': AnalyzeRefResult,
  'analyze-src-input': AnalyzeSrcInput,
  'analyze-src-result': AnalyzeSrcResult,
} as const;
