import {
  AiError,
  AiService,
  ModelRouter,
  OpenRouterProvider,
  PromptRegistry,
  heuristicBeats,
  judgeStyle,
  labelContent,
  modelPlan,
  type ChatProvider,
} from '@replicut/ai';
import { JobDelivery, PlanInput, type JobFailure, type PlanResult } from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import { PlanImpossible, heuristicPlan } from './heuristic.js';

type Report = (step: string, pct: number) => Promise<void>;

export class JobFailed extends Error {
  constructor(
    readonly status: number,
    readonly failure: JobFailure,
  ) {
    super(failure.message);
  }
}

class JobTakenBack extends Error {}

/** Chat provider for a job: OpenRouter when a key is set, otherwise none (offline mode). */
export type ProviderFactory = () => ChatProvider | null;

export const envProvider: ProviderFactory = () => {
  const apiKey = process.env['OPENROUTER_API_KEY'];
  return apiKey ? new OpenRouterProvider({ apiKey }) : null;
};

const prompts = new PromptRegistry();
/** Per-generation model spend cap (PRD 7.7: about INR 15). */
const BUDGET_USD = Number(process.env['AI_BUDGET_USD'] ?? '0.18');

async function dataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`frame download failed: HTTP ${res.status}`);
  return `data:image/jpeg;base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
}

/**
 * The plan job (PRD 7.1 engines 1-3): vision labels for a new StyleDNA, story beats for the
 * source, then the EditPlan. With a model, labelling failures fall back to measured values and
 * position-based beats; a plan the models cannot get right fails with PLAN_INVALID. Without a
 * model (offline), the deterministic planner is used.
 */
export async function runPlan(
  input: PlanInput,
  report: Report,
  provider: ChatProvider | null,
): Promise<PlanResult> {
  const ai = provider
    ? new AiService({
        provider,
        router: new ModelRouter(input.models),
        prompts,
        budgetUsd: BUDGET_USD,
      })
    : null;
  let style = input.styleDna;
  let content = input.contentDna;

  await report('mapping_style', 10);
  if (ai && input.judgeStyle && input.referenceFrameUrls.length > 0) {
    try {
      style = await judgeStyle(ai, style, await Promise.all(input.referenceFrameUrls.map(dataUrl)));
    } catch (err) {
      if (!(err instanceof AiError)) throw err;
    }
  }

  await report('finding_beats', 35);
  if (content.beats.length === 0) {
    content = ai
      ? await labelContent(ai, content).catch(() => heuristicBeats(content))
      : heuristicBeats(content);
  }

  await report('writing_plan', 60);
  let editPlan;
  try {
    editPlan = ai
      ? await modelPlan(ai, style, content, input.captionScript)
      : heuristicPlan(style, content);
  } catch (err) {
    if (err instanceof AiError || err instanceof PlanImpossible) {
      const lastError = ai?.calls.findLast((c) => c.error)?.error;
      throw new JobFailed(422, {
        code: 'PLAN_INVALID',
        message: `${err.message}${lastError ? ` Last model error: ${lastError}` : ''}`.slice(
          0,
          480,
        ),
        retryable: false,
        aiCalls: ai?.calls ?? [],
      });
    }
    throw err;
  }
  await report('writing_plan', 100);
  return { editPlan, styleDna: style, contentDna: content, aiCalls: ai?.calls ?? [] };
}

export function registerPlanJob(app: FastifyInstance, providerFactory: ProviderFactory): void {
  app.post('/internal/jobs/:type', async (req, reply) => {
    const fail = (status: number, f: JobFailure) => reply.code(status).send(f);
    const delivery = JobDelivery.safeParse(req.body);
    if (
      (req.params as { type?: string }).type !== 'plan' ||
      !delivery.success ||
      delivery.data.type !== 'plan'
    ) {
      return fail(404, {
        code: 'UNKNOWN_JOB',
        message: 'This worker handles plan jobs.',
        retryable: false,
      });
    }
    const input = PlanInput.safeParse(delivery.data.input);
    if (!input.success) {
      return fail(422, {
        code: 'BAD_INPUT',
        message: input.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')
          .slice(0, 500),
        retryable: false,
      });
    }
    const progressUrl = delivery.data.progressUrl;
    const report: Report = async (step, pct) => {
      const res = await fetch(progressUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ step, pct }),
      });
      if (!res.ok) throw new JobTakenBack();
    };
    try {
      return await runPlan(input.data, report, providerFactory());
    } catch (err) {
      if (err instanceof JobFailed) return fail(err.status, err.failure);
      if (err instanceof JobTakenBack) {
        return fail(409, {
          code: 'JOB_NOT_RUNNING',
          message: 'Job was taken back.',
          retryable: false,
        });
      }
      req.log.error({ err }, 'plan failed');
      return fail(500, {
        code: 'PLAN_FAILED',
        message: String(err).slice(0, 500),
        retryable: true,
      });
    }
  });
}
