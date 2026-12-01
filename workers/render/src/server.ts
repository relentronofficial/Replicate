import { z } from 'zod';
import { buildApp } from './app.js';
import { probeToolchain } from './toolchain.js';

const { HOST, PORT } = z
  .object({
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().positive().default(8003),
  })
  .parse(process.env);

const app = buildApp({ probeToolchain });
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close());
}
await app.listen({ host: HOST, port: PORT });
