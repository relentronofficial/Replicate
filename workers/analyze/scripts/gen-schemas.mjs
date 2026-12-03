// Generates pydantic v2 models from the JSON Schema exported by @replicut/schemas.
// Run `pnpm --filter @replicut/schemas build` first. CI re-runs this and fails on any diff.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const jsonDir = join(root, '..', '..', 'packages', 'schemas', 'json');
const outDir = join(root, 'src', 'replicut_analyze', 'schemas');
mkdirSync(outDir, { recursive: true });

const schemas = {
  'style-dna.v1': 'style_dna',
  'content-dna.v1': 'content_dna',
  'edit-plan.v1': 'edit_plan',
  'job-delivery': 'job_delivery',
  'job-progress-report': 'job_progress_report',
  'job-failure': 'job_failure',
  'analyze-ref-input': 'analyze_ref_input',
  'analyze-ref-result': 'analyze_ref_result',
  'analyze-src-input': 'analyze_src_input',
  'analyze-src-result': 'analyze_src_result',
};

for (const [name, module] of Object.entries(schemas)) {
  execFileSync(
    'uv',
    [
      'run', 'datamodel-codegen',
      '--input', join(jsonDir, `${name}.json`),
      '--input-file-type', 'jsonschema',
      '--output', join(outDir, `${module}.py`),
      '--output-model-type', 'pydantic_v2.BaseModel',
      '--target-python-version', '3.12',
      '--use-annotated',
      '--enum-field-as-literal', 'all',
      '--field-constraints',
      '--use-title-as-name',
      '--use-double-quotes',
      '--disable-timestamp',
      '--formatters', 'ruff-check', 'ruff-format',
      '--custom-file-header', `# Generated from packages/schemas/json/${name}.json. Do not edit; run \`pnpm --filter @replicut/analyze gen:schemas\`.`,
    ],
    { cwd: root, stdio: 'inherit' },
  );
  console.log(`wrote src/replicut_analyze/schemas/${module}.py`);
}

writeFileSync(
  join(outDir, '__init__.py'),
  '"""Pydantic models generated from @replicut/schemas. Do not edit."""\n\n' +
    'from .analyze_ref_input import AnalyzeRefInput\n' +
    'from .analyze_ref_result import AnalyzeRefResult\n' +
    'from .analyze_src_input import AnalyzeSrcInput\n' +
    'from .analyze_src_result import AnalyzeSrcResult\n' +
    'from .content_dna import ContentDNA\n' +
    'from .edit_plan import EditPlan\n' +
    'from .job_delivery import JobDelivery\n' +
    'from .job_failure import JobFailure\n' +
    'from .job_progress_report import JobProgressReport\n' +
    'from .style_dna import StyleDNA\n\n' +
    '__all__ = [\n' +
    '    "AnalyzeRefInput",\n' +
    '    "AnalyzeRefResult",\n' +
    '    "AnalyzeSrcInput",\n' +
    '    "AnalyzeSrcResult",\n' +
    '    "ContentDNA",\n' +
    '    "EditPlan",\n' +
    '    "JobDelivery",\n' +
    '    "JobFailure",\n' +
    '    "JobProgressReport",\n' +
    '    "StyleDNA",\n' +
    ']\n',
);
