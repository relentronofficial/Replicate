// Pre-builds the Remotion bundle (webpack) into remotion-bundle/, so the render worker does not
// bundle at run time. Used by the Docker image; without it the worker bundles on first use.
import { bundle } from '@remotion/bundler';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = await bundle({
  entryPoint: join(root, 'remotion', 'index.ts'),
  publicDir: join(root, 'fonts'),
  outDir: join(root, 'remotion-bundle'),
});
console.log(`Remotion bundle: ${out}`);
