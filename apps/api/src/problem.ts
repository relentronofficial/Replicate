import type { Problem, ProblemCode } from '@replicut/schemas';
import type { FastifyInstance } from 'fastify';
import type { ZodError } from 'zod';

const TITLES: Record<ProblemCode, string> = {
  VALIDATION_FAILED: 'Request validation failed',
  NOT_FOUND: 'Not found',
  FILE_TOO_LARGE: 'File too large',
  UNSUPPORTED_MEDIA_TYPE: 'Unsupported media type',
  UPLOAD_INCOMPLETE: 'Upload incomplete',
  SOURCE_TOO_LONG: 'Source video too long',
  REFERENCE_TOO_LONG: 'Reference video too long',
  NO_VIDEO_STREAM: 'No video stream',
  NO_AUDIO_STREAM: 'No audio stream',
  MUSIC_TOO_LONG: 'Music track too long',
  CORRUPT_FILE: 'Corrupt or unreadable file',
  INVALID_STATE: 'Invalid state',
  INTERNAL_ERROR: 'Internal error',
};

/** An error that the api returns as RFC 9457 problem+json (PRD 9.1). */
export class ProblemError extends Error {
  constructor(
    readonly status: number,
    readonly code: ProblemCode,
    readonly detail?: string,
    readonly errors?: Problem['errors'],
  ) {
    super(detail ?? TITLES[code]);
  }

  toProblem(): Problem {
    return {
      type: `https://replicut.ai/problems/${this.code.toLowerCase().replaceAll('_', '-')}`,
      title: TITLES[this.code],
      status: this.status,
      code: this.code,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.errors ? { errors: this.errors } : {}),
    };
  }

  static fromZod(err: ZodError): ProblemError {
    return new ProblemError(
      422,
      'VALIDATION_FAILED',
      'The request is invalid.',
      err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    );
  }
}

export function registerProblemHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err, _req, reply) => {
    let problem: ProblemError;
    if (err instanceof ProblemError) {
      problem = err;
    } else if (
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      err.statusCode === 400
    ) {
      // Fastify body parsing errors (malformed JSON, wrong content type).
      problem = new ProblemError(400, 'VALIDATION_FAILED', 'The request body could not be parsed.');
    } else {
      app.log.error({ err }, 'unhandled error');
      problem = new ProblemError(500, 'INTERNAL_ERROR');
    }
    return reply.code(problem.status).type('application/problem+json').send(problem.toProblem());
  });

  app.setNotFoundHandler((_req, reply) => {
    const problem = new ProblemError(404, 'NOT_FOUND');
    return reply.code(404).type('application/problem+json').send(problem.toProblem());
  });
}
