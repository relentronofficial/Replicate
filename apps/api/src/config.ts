import { z } from 'zod';

const Env = z.object({
  DATABASE_URL: z.url(),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  /** fake-gcs-server as seen from the api, e.g. http://storage:4443. */
  STORAGE_URL: z.url().default('http://localhost:4443'),
  /** fake-gcs-server as seen from the browser. */
  STORAGE_PUBLIC_URL: z.url().default('http://localhost:4443'),
  UPLOADS_BUCKET: z.string().min(3).default('replicut-uploads'),
});
export type Config = z.infer<typeof Env>;

/** Reads and validates configuration from the environment; throws with every problem listed. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return Env.parse(env);
}
