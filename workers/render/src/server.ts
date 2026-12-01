import { z } from 'zod';
import { buildApp } from './app.js';
import { probeToolchain } from './toolchain.js';

const { HOST, PORT, STUB_STEP_MS } = z
  .object({
    HOST: z.string().default('0.0.0.0'),
    STUB_STEP_MS: z.coerce.number().int().nonnegative().default(500),
    PORT: z.coerce.number().int().positive().default(8003),
  })
  .parse(process.env);

const app = buildApp({ probeToolchain, stepDelayMs: STUB_STEP_MS });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen({ host: HOST, port: PORT });
