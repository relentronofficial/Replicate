import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AiRole } from '@replicut/schemas';

/** A versioned prompt from `prompts/*.md` (PRD 7.3). */
export interface Prompt {
  id: string;
  version: number;
  role: AiRole;
  /** `id@version`, logged with every call. */
  ref: string;
  system: string;
  user: string;
}

export const PROMPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'prompts');

/**
 * Parses a prompt file: front matter (id, version, role), then `## System` and `## User`
 * sections. `{{name}}` placeholders are filled by `render`.
 */
export function parsePrompt(text: string): Prompt {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match?.[1] || match[2] === undefined) throw new Error('prompt needs front matter');
  const meta = Object.fromEntries(
    match[1].split('\n').map((line) => {
      const [key, ...rest] = line.split(':');
      return [key?.trim(), rest.join(':').trim()];
    }),
  );
  const sections = Object.fromEntries(
    match[2]
      .split(/^## /m)
      .filter((s) => s.trim())
      .map((s) => {
        const [title, ...body] = s.split('\n');
        return [title?.trim().toLowerCase(), body.join('\n').trim()];
      }),
  );
  const id = String(meta['id'] ?? '');
  const version = Number(meta['version']);
  if (!id || !Number.isInteger(version) || !sections['system'] || !sections['user']) {
    throw new Error(`prompt ${id || '(no id)'} needs id, integer version, ## System and ## User`);
  }
  return {
    id,
    version,
    role: AiRole.parse(meta['role']),
    ref: `${id}@${version}`,
    system: sections['system'],
    user: sections['user'],
  };
}

export class PromptRegistry {
  private readonly prompts = new Map<string, Prompt>();

  constructor(dir: string = PROMPTS_DIR) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const prompt = parsePrompt(readFileSync(join(dir, file), 'utf8'));
      this.prompts.set(prompt.id, prompt);
    }
  }

  get(id: string): Prompt {
    const prompt = this.prompts.get(id);
    if (!prompt) throw new Error(`unknown prompt ${id}`);
    return prompt;
  }
}

/** Fills `{{name}}` placeholders; a missing value is an error, not an empty string. */
export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
    const value = vars[name];
    if (value === undefined) throw new Error(`prompt variable ${name} missing`);
    return value;
  });
}
