import { EditPlan, validatePlan, type ContentDNA, type StyleDNA } from '@replicut/schemas';
import type { AiService } from './service.js';
import { transcriptLines } from './tasks.js';

export type CaptionScript = 'latn' | 'taml' | 'mixed';

const SCRIPT_NAMES: Record<CaptionScript, string> = {
  latn: 'Tanglish written in Latin letters',
  taml: 'Tamil script',
  mixed: 'Tamil script for Tamil words and Latin letters for English words',
};

/** Reasoning-model plan (PRD 7.1 engine 3), checked by the code validator with retries. */
export async function modelPlan(
  ai: AiService,
  style: StyleDNA,
  content: ContentDNA,
  script: CaptionScript,
): Promise<EditPlan> {
  const avgShot = style.editing === 'unknown' ? 2.5 : style.editing.avgShotSec;
  const { data } = await ai.run({
    promptId: 'edit-plan',
    schema: EditPlan,
    vars: {
      duration: content.durationSec.toFixed(2),
      avgShot: avgShot.toFixed(2),
      script: SCRIPT_NAMES[script],
      style: JSON.stringify(style),
      beats:
        content.beats
          .map((b) => `${b.beat} ${b.s.toFixed(2)}-${b.e.toFixed(2)}: ${b.text}`)
          .join('\n') || '(none)',
      silences:
        content.silences.map((s) => `${s.s.toFixed(2)}-${s.e.toFixed(2)}`).join(', ') || '(none)',
      transcript: transcriptLines(content) || '(no speech)',
    },
    validate: (plan) => validatePlan(plan, { sourceDurationSec: content.durationSec }),
    temperature: 0.3,
  });
  return data;
}
